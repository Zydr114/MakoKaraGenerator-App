'use strict';

const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const FILE_PERSISTENT_ACLS = 0x00000008;

let cachedCurrentUserSid = null;
const volumeInfoCache = new Map();
const protectedDirCache = new Set();
const verifiedDirCache = new Set();

function normalizeCasePath(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSamePath(left, right) {
  return normalizeCasePath(left) === normalizeCasePath(right);
}

function isInsideRoot(root, target) {
  const rel = path.relative(normalizeCasePath(root), normalizeCasePath(target));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function getWindowsSystemRoot() {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) throw new Error('Cannot locate the Windows system directory.');
  return systemRoot;
}

function encodedPowerShell(script, extraEnv = {}) {
  // PowerShell 7's inherited module path can break Windows PowerShell 5.1.
  const childEnv = { ...process.env, ...extraEnv };
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase() === 'PSMODULEPATH') delete childEnv[key];
  }
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64');
  const systemRoot = getWindowsSystemRoot();
  return {
    command: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    options: { encoding: 'utf8', windowsHide: true, env: childEnv },
  };
}

function runEncodedPowerShell(script, extraEnv) {
  const { command, args, options } = encodedPowerShell(script, extraEnv);
  return childProcess.execFileSync(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function getCurrentUserSid() {
  if (process.platform !== 'win32') return null;
  if (cachedCurrentUserSid) return cachedCurrentUserSid;
  const output = childProcess.execFileSync(
    path.join(getWindowsSystemRoot(), 'System32', 'whoami.exe'),
    ['/user', '/fo', 'csv', '/nh'],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  ).trim();
  const match = output.match(/S-1-\d+(?:-\d+)+/);
  if (!match) {
    throw new Error(`Unable to determine current Windows user SID from whoami output: ${output}`);
  }
  cachedCurrentUserSid = match[0];
  return cachedCurrentUserSid;
}

function findDeepestExistingPath(targetPath) {
  let current = path.resolve(targetPath);
  for (;;) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Target volume root does not exist: ${targetPath}`);
    }
    current = parent;
  }
}

function assertNoSymlinkAncestors(targetPath, label = 'Private path') {
  const resolved = path.resolve(targetPath);
  let existing;
  try {
    existing = findDeepestExistingPath(resolved);
  } catch {
    throw new Error(`${label} root does not exist: ${resolved}`);
  }
  let cursor = existing;
  for (;;) {
    const info = fs.lstatSync(cursor);
    if (info.isSymbolicLink()) {
      throw new Error(`${label} cannot be or traverse a symlink: ${cursor}`);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const canonical = fs.realpathSync(existing);
  if (!isSamePath(canonical, existing)) {
    throw new Error(`${label} cannot be or traverse a symlink: ${existing}`);
  }
  return existing;
}

// Run in stock Windows PowerShell 5.1. Targets travel as data, never as script.
// Parent admission (including the post-write DACL read) must finish before
// creating a child. Keep this code compatible with the .NET Framework compiler.
const windowsPrivateFs = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

public static class MakoPrivateFs {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool GetVolumePathNameW(string path, StringBuilder root, uint length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool GetVolumeInformationW(string root, IntPtr volume, uint volumeSize,
    IntPtr serial, IntPtr maxComponentLength, out uint flags, StringBuilder fileSystem, uint length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool CreateDirectoryW(string path, IntPtr attributes);

  public static string InspectVolume(string existing, bool requireAcl) {
    var root = new StringBuilder(1024);
    if (!GetVolumePathNameW(existing, root, 1024))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    var name = new StringBuilder(256);
    uint flags;
    if (!GetVolumeInformationW(root.ToString(), IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, out flags, name, 256))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    if (requireAcl && (flags & 8) == 0)
      throw new IOException("Private runtime directory requires FILE_PERSISTENT_ACLS on " + root);
    return root.ToString() + "|" + flags + "|" + name;
  }

  private static string CheckPath(string path, bool creating) {
    string existing = null;
    for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent) {
      FileAttributes attrs;
      try { attrs = File.GetAttributes(dir.FullName); }
      catch (DirectoryNotFoundException) { if (creating) continue; throw; }
      catch (FileNotFoundException) { if (creating) continue; throw; }
      if ((attrs & FileAttributes.ReparsePoint) != 0 || (attrs & FileAttributes.Directory) == 0)
        throw new IOException("Not a directory or found a reparse point: " + dir.FullName);
      if (existing == null) existing = dir.FullName;
    }
    if (existing == null) throw new IOException("Volume root not found: " + path);
    return existing;
  }

  private static bool IsPrivate(DirectoryInfo dir, SecurityIdentifier sid) {
    var acl = dir.GetAccessControl(AccessControlSections.Access);
    var rules = acl.GetAccessRules(true, true, typeof(SecurityIdentifier));
    if (!acl.AreAccessRulesProtected || rules.Count != 1) return false;
    var rule = (FileSystemAccessRule)rules[0];
    return sid.Equals(rule.IdentityReference) && rule.AccessControlType == AccessControlType.Allow
      && rule.FileSystemRights == FileSystemRights.FullControl
      && rule.InheritanceFlags == (InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit)
      && rule.PropagationFlags == PropagationFlags.None && !rule.IsInherited;
  }

  public static void EnsureDirectory(string path, SecurityIdentifier sid, bool exclusive) {
    InspectVolume(CheckPath(path, true), true);
    if (exclusive) {
      // A backend run directory must never reuse a pre-existing credential path.
      if (!CreateDirectoryW(path, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } else {
      Directory.CreateDirectory(path);
    }
    CheckPath(path, false);
    var dir = new DirectoryInfo(path);
    if (!IsPrivate(dir, sid)) {
      var access = new DirectorySecurity();
      access.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;" + sid.Value + ")", AccessControlSections.Access);
      dir.SetAccessControl(access);
      if (!IsPrivate(dir, sid)) throw new IOException("Expected a current-user-only DACL: " + path);
    }
  }
}
'@
`;

function getWindowsVolumeInfo(targetPath) {
  if (process.platform !== 'win32') {
    return { volumeRoot: '/', fileSystemFlags: FILE_PERSISTENT_ACLS, fileSystemName: 'posix' };
  }
  const existing = findDeepestExistingPath(targetPath);
  const parsedRoot = path.parse(existing).root;
  const cacheKey = parsedRoot.toUpperCase();
  if (volumeInfoCache.has(cacheKey)) {
    return volumeInfoCache.get(cacheKey);
  }
  const psScript = windowsPrivateFs + '[MakoPrivateFs]::InspectVolume($env:MAKO_VOL_TARGET, $false)';
  const raw = runEncodedPowerShell(psScript, { MAKO_VOL_TARGET: existing });
  const [volumeRoot, flagsText, fileSystemName] = raw.split('|');
  const fileSystemFlags = Number(flagsText);
  if (!volumeRoot || !Number.isFinite(fileSystemFlags)) {
    throw new Error(`Unable to inspect volume capabilities for ${existing}: ${raw}`);
  }
  const result = { volumeRoot, fileSystemFlags, fileSystemName: fileSystemName || '' };
  if (isSamePath(volumeRoot, parsedRoot)) {
    volumeInfoCache.set(cacheKey, result);
  }
  return result;
}

function assertPersistentAclVolume(targetPath, options = {}) {
  if (process.platform !== 'win32') return null;
  const getter = options.getVolumeInfo ?? getWindowsVolumeInfo;
  const info = getter(targetPath);
  if ((info.fileSystemFlags & FILE_PERSISTENT_ACLS) === 0) {
    throw new Error(
      `Private runtime directory requires NTFS persistent ACLs (FILE_PERSISTENT_ACLS 0x00000008 missing on ${info.volumeRoot}, fs=${info.fileSystemName || 'unknown'}): ${targetPath}`,
    );
  }
  return info;
}

// Cache only exact directories after full verification. Ancestors never vouch
// for pre-existing descendants. Same-user ACL mutation after admission is outside
// this process-local cache trust boundary; no per-file ACL shell is required.
function readWindowsDirectoryAclSids(dirPath) {
  const psScript = [
    '$acl = Get-Acl -LiteralPath $env:MAKO_ACL_TARGET',
    '$items = @($acl.Access | ForEach-Object {',
    '  $sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value',
    '  [PSCustomObject]@{ sid = $sid; type = $_.AccessControlType.ToString(); rights = [int]$_.FileSystemRights; inheritance = [int]$_.InheritanceFlags; propagation = [int]$_.PropagationFlags }',
    '})',
    'ConvertTo-Json -InputObject @{ protected = $acl.AreAccessRulesProtected; rules = $items } -Compress',
  ].join('\n');
  return JSON.parse(runEncodedPowerShell(psScript, { MAKO_ACL_TARGET: dirPath }));
}

function assertWindowsDirectoryAcl(acl, currentSid, label, resolved) {
  const rules = acl.rules;
  if (acl.protected !== true || !Array.isArray(rules) || rules.length !== 1 ||
      rules[0].sid !== currentSid || rules[0].type !== 'Allow' ||
      rules[0].rights !== 2032127 || rules[0].inheritance !== 3 || rules[0].propagation !== 0) {
    throw new Error(`${label} must be private (protected current-user-only inheritable DACL required): ${resolved}`);
  }
}

// No directory in a failed or truncated batch may populate the trust cache.
function windowsDirectoryPlan(dirs, options) {
  const label = options.label ?? 'Private directory';
  const plan = [];
  for (const dir of dirs) {
    assertNoSymlinkAncestors(dir, label);
    if (options.getVolumeInfo) assertPersistentAclVolume(dir, options);
    const exclusive = dir === options.exclusive;
    if (!exclusive && protectedDirCache.has(normalizeCasePath(dir)) && fs.existsSync(dir)) {
      assertPrivateDir(dir, options);
      continue;
    }
    plan.push({ path: dir, exclusive });
  }
  return plan;
}

const ensureScript = windowsPrivateFs + `
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$count = 0
foreach ($item in ($env:MAKO_ACL_PLAN | ConvertFrom-Json)) {
  [MakoPrivateFs]::EnsureDirectory($item.path, $sid, $item.exclusive)
  $count++
}
Write-Output ("verified|" + $count + "|" + $sid.Value)
`;

function acceptVerifiedPlan(plan, result, options) {
  const label = options.label ?? 'Private directory';
  const match = /^verified\|(\d+)\|(S-1-\d+(?:-\d+)+)$/.exec(result);
  if (!match || Number(match[1]) !== plan.length || (cachedCurrentUserSid && cachedCurrentUserSid !== match[2])) {
    throw new Error(`${label} batch did not verify all current-user-only DACLs`);
  }
  for (const { path: dir } of plan) {
    assertNoSymlinkAncestors(dir, label);
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`${label} must be a directory: ${dir}`);
    if (options.readAclSids) assertWindowsDirectoryAcl(options.readAclSids(dir), match[2], label, dir);
  }
  cachedCurrentUserSid = match[2];
  for (const { path: dir } of plan) {
    const key = normalizeCasePath(dir);
    verifiedDirCache.add(key);
    protectedDirCache.add(key);
  }
}

// Before Electron ready, path setup must finish synchronously. Once the splash
// is visible, keep processing UI/close events while PowerShell prepares the host.
async function ensurePrivateDirsAsync(dirPaths, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  if (process.platform !== 'win32') return ensurePrivateDirs(dirPaths, options);
  const plan = windowsDirectoryPlan(dirPaths.map(dir => path.resolve(dir)), options);
  if (plan.length === 0) return;
  const ps = encodedPowerShell(ensureScript, { MAKO_ACL_PLAN: JSON.stringify(plan) });
  const result = await new Promise((resolve, reject) => {
    childProcess.execFile(ps.command, ps.args, { ...ps.options, signal }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
  signal?.throwIfAborted();
  acceptVerifiedPlan(plan, result, options);
}

function ensurePrivateDirs(dirPaths, options = {}) {
  const dirs = dirPaths.map(dir => path.resolve(dir));
  if (process.platform === 'win32') {
    const plan = windowsDirectoryPlan(dirs, options);
    if (plan.length === 0) return;
    const result = runEncodedPowerShell(ensureScript, { MAKO_ACL_PLAN: JSON.stringify(plan) });
    acceptVerifiedPlan(plan, result, options);
    return;
  }

  const label = options.label ?? 'Private directory';
  for (const resolved of dirs) {
    assertNoSymlinkAncestors(resolved, label);
    fs.mkdirSync(resolved, { recursive: resolved !== options.exclusive, mode: 0o700 });
    const info = fs.lstatSync(resolved);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`${label} cannot be a symlink: ${resolved}`);
    }
    if (info.uid !== process.getuid()) {
      throw new Error(`${label} must be owned by current user: ${resolved}`);
    }
    if ((info.mode & 0o777) !== 0o700) {
      if (options.strictExistingMode) {
        throw new Error(`${label} must have mode 0700: ${resolved}`);
      }
      fs.chmodSync(resolved, 0o700);
    }
  }
}

function ensurePrivateDir(dirPath, options = {}) {
  const resolved = path.resolve(dirPath);
  ensurePrivateDirs([resolved], options);
  return resolved;
}

function assertPrivateDir(dirPath, options = {}) {
  const label = options.label ?? 'Private directory';
  const resolved = path.resolve(dirPath);
  const info = fs.lstatSync(resolved);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`${label} must be private and cannot be a symlink: ${resolved}`);
  }
  if (!isSamePath(fs.realpathSync(resolved), resolved)) {
    throw new Error(`${label} must be private and cannot be a symlink: ${resolved}`);
  }

  if (process.platform !== 'win32') {
    if (info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) {
      throw new Error(`${label} must be private: ${resolved}`);
    }
    return resolved;
  }

  const cacheKey = normalizeCasePath(resolved);
  if (verifiedDirCache.has(cacheKey)) return resolved;
  assertPersistentAclVolume(resolved, options);
  const acl = (options.readAclSids ?? readWindowsDirectoryAclSids)(resolved);
  assertWindowsDirectoryAcl(acl, getCurrentUserSid(), label, resolved);
  verifiedDirCache.add(cacheKey);
  return resolved;
}

function assertPrivateFile(filePath, options = {}) {
  const label = options.label ?? 'Private file';
  const expectedMode = options.mode ?? 0o600;
  const resolved = path.resolve(filePath);
  const info = fs.lstatSync(resolved);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`${label} must be private and cannot be a symlink: ${resolved}`);
  }
  assertNoSymlinkAncestors(path.dirname(resolved), label);
  if (process.platform !== 'win32') {
    if (info.uid !== process.getuid() || (info.mode & 0o777) !== expectedMode) {
      throw new Error(
        `${label} must be private (mode ${expectedMode.toString(8)}, actual ${(info.mode & 0o777).toString(8)}): ${resolved}`,
      );
    }
    return resolved;
  }
  assertPrivateDir(path.dirname(resolved), { ...options, label });
  return resolved;
}

async function writePrivateJsonAtomic(filePath, info, options = {}) {
  const resolved = path.resolve(filePath);
  ensurePrivateDir(path.dirname(resolved), options);
  const temp = `${resolved}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const handle = await fsp.open(temp, 'w', 0o600);
  try {
    await handle.writeFile(JSON.stringify(info, null, 2) + '\n');
  } finally {
    await handle.close();
  }
  await fsp.rename(temp, resolved);
}

function clearCachesForTesting() {
  volumeInfoCache.clear();
  protectedDirCache.clear();
  verifiedDirCache.clear();
}

module.exports = {
  FILE_PERSISTENT_ACLS,
  assertNoSymlinkAncestors,
  assertPersistentAclVolume,
  assertPrivateDir,
  assertWindowsDirectoryAcl,
  assertPrivateFile,
  clearCachesForTesting,
  ensurePrivateDir,
  ensurePrivateDirs,
  ensurePrivateDirsAsync,
  getCurrentUserSid,
  getWindowsVolumeInfo,
  isInsideRoot,
  isSamePath,
  normalizeCasePath,
  writePrivateJsonAtomic,
};
