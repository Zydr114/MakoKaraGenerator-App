#include "ipc-core.h"
#include <cstring>
#include <errno.h>
#include <fcntl.h>
#include <node_api.h>
#include <string>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <unordered_set>
#include <uv.h>
#include <vector>

namespace {
constexpr size_t kMaxPacket = MKG_GPU_MAX_PACKET_BYTES;
struct State {
  std::unordered_set<int> received;
};
struct PollContext {
  uv_poll_t handle{};
  napi_env env = nullptr;
  napi_ref callbackRef = nullptr;
  bool active = false;
};
struct Connection {
  int fd = -1;
  pid_t pid = 0;
  PollContext *poll = nullptr;
};
void DestroyPollContext(uv_handle_t *handle) {
  auto *ctx = static_cast<PollContext *>(handle->data);
  delete ctx;
}
void StopWatch(Connection *c) {
  if (!c || !c->poll)
    return;
  PollContext *ctx = c->poll;
  c->poll = nullptr;
  ctx->active = false;
  uv_poll_stop(&ctx->handle);
  if (ctx->callbackRef && ctx->env) {
    napi_delete_reference(ctx->env, ctx->callbackRef);
    ctx->callbackRef = nullptr;
  }
  uv_close(reinterpret_cast<uv_handle_t *>(&ctx->handle), DestroyPollContext);
}
void OnPollReadable(uv_poll_t *handle, int /*status*/, int /*events*/) {
  auto *ctx = static_cast<PollContext *>(handle->data);
  if (!ctx || !ctx->active || !ctx->callbackRef || !ctx->env)
    return;
  napi_handle_scope scope = nullptr;
  if (napi_open_handle_scope(ctx->env, &scope) != napi_ok)
    return;
  napi_value cb = nullptr;
  napi_value global = nullptr;
  if (napi_get_reference_value(ctx->env, ctx->callbackRef, &cb) == napi_ok &&
      cb && napi_get_global(ctx->env, &global) == napi_ok) {
    napi_call_function(ctx->env, global, cb, 0, nullptr, nullptr);
  }
  napi_close_handle_scope(ctx->env, scope);
}
napi_value Fail(napi_env e, const char *what) {
  napi_throw_error(e, nullptr, what);
  return nullptr;
}
napi_value Number(napi_env e, int v) {
  napi_value n;
  napi_create_int32(e, v, &n);
  return n;
}
napi_value Undefined(napi_env e) {
  napi_value v;
  napi_get_undefined(e, &v);
  return v;
}
bool String(napi_env e, napi_value v, std::string &s) {
  napi_valuetype t;
  napi_typeof(e, v, &t);
  if (t != napi_string)
    return false;
  size_t n;
  napi_get_value_string_utf8(e, v, nullptr, 0, &n);
  if (n > kMaxPacket)
    return false;
  std::vector<char> b(n + 1);
  napi_get_value_string_utf8(e, v, b.data(), b.size(), &n);
  s.assign(b.data(), n);
  return true;
}
Connection *Conn(napi_env e, napi_value v) {
  void *p = nullptr;
  if (napi_get_value_external(e, v, &p) != napi_ok || !p)
    return nullptr;
  return static_cast<Connection *>(p);
}
void FinalizeConnection(napi_env, void *p, void *) {
  auto *c = static_cast<Connection *>(p);
  StopWatch(c);
  if (c->fd >= 0)
    ::close(c->fd);
  delete c;
}
void FinalizeState(void *p) {
  auto *s = static_cast<State *>(p);
  for (int fd : s->received)
    ::close(fd);
  delete s;
}
napi_value Connect(napi_env e, napi_callback_info info) {
  size_t n = 1;
  napi_value a[1];
  napi_get_cb_info(e, info, &n, a, nullptr, nullptr);
  std::string path;
  if (n != 1 || !String(e, a[0], path) || path.empty() ||
      path.find('\0') != std::string::npos ||
      path.size() >= sizeof(sockaddr_un::sun_path))
    return Fail(e, "invalid socket path");
  int fd = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0)
    return Fail(e, "socket failed");
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  std::memcpy(addr.sun_path, path.c_str(), path.size() + 1);
  if (connect(fd, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) < 0) {
    ::close(fd);
    return Fail(e, "connect failed");
  }
  ucred cred{};
  socklen_t len = sizeof(cred);
  if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &cred, &len) < 0 ||
      cred.uid != getuid()) {
    ::close(fd);
    return Fail(e, "producer must have same uid");
  }
  int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
    ::close(fd);
    return Fail(e, "nonblocking setup failed");
  }
  auto *c = new Connection{fd, cred.pid};
  napi_value result;
  napi_create_external(e, c, FinalizeConnection, nullptr, &result);
  return result;
}
napi_value Receive(napi_env e, napi_callback_info info) {
  size_t n = 1;
  napi_value a[1];
  void *data;
  napi_get_cb_info(e, info, &n, a, nullptr, &data);
  auto *c = n == 1 ? Conn(e, a[0]) : nullptr;
  if (!c || c->fd < 0)
    return Fail(e, "closed connection");
  auto packet = mkg::ipc::Receive(c->fd);
  if (!packet.available) {
    napi_value value;
    napi_get_null(e, &value);
    return value;
  }
  auto &fds = packet.fds;
  napi_value global, json, parse, payload, metadata;
  napi_get_global(e, &global);
  napi_get_named_property(e, global, "JSON", &json);
  napi_get_named_property(e, json, "parse", &parse);
  napi_create_string_utf8(e, packet.bytes.data(), packet.bytes.size(),
                          &payload);
  if (napi_call_function(e, json, parse, 1, &payload, &metadata) != napi_ok) {
    return nullptr;
  }
  napi_valuetype type;
  napi_typeof(e, metadata, &type);
  bool isArray = false;
  napi_is_array(e, metadata, &isArray);
  napi_value nullValue;
  napi_get_null(e, &nullValue);
  bool null = false;
  napi_strict_equals(e, metadata, nullValue, &null);
  if (type != napi_object || isArray || null) {
    return Fail(e, "packet metadata must be a plain JSON object");
  }
  auto *s = static_cast<State *>(data);
  napi_value result, array;
  napi_create_object(e, &result);
  napi_create_array_with_length(e, fds.size(), &array);
  size_t inserted = 0;
  try {
    for (size_t i = 0; i < fds.size(); i++) {
      s->received.insert(fds[i]);
      inserted++;
      napi_set_element(e, array, i, Number(e, fds[i]));
    }
  } catch (...) {
    for (size_t i = 0; i < inserted; i++)
      s->received.erase(fds[i]);
    throw;
  }
  packet.fds
      .clear(); // Ownership has moved to State, not the packet destructor.
  napi_set_named_property(e, result, "metadata", metadata);
  napi_set_named_property(e, result, "fds", array);
  napi_set_named_property(e, result, "peerPid", Number(e, c->pid));
  return result;
}
napi_value Send(napi_env e, napi_callback_info info) {
  size_t n = 2;
  napi_value a[2];
  napi_get_cb_info(e, info, &n, a, nullptr, nullptr);
  auto *c = n == 2 ? Conn(e, a[0]) : nullptr;
  std::string bytes;
  if (!c || c->fd < 0 || !String(e, a[1], bytes) || bytes.empty())
    return Fail(e, "send expects connection and bounded JSON string");
  if (mkg::ipc::Send(c->fd, bytes.data(), bytes.size(), nullptr, 0) !=
      MKG_GPU_OK)
    return Fail(e, "send would block; do not infer producer slot release");
  return Undefined(e);
}
napi_value CloseFd(napi_env e, napi_callback_info info) {
  size_t n = 1;
  napi_value a[1];
  void *data;
  napi_get_cb_info(e, info, &n, a, nullptr, &data);
  int32_t fd;
  if (n != 1 || napi_get_value_int32(e, a[0], &fd) != napi_ok)
    return Fail(e, "invalid fd");
  auto *s = static_cast<State *>(data);
  if (s->received.erase(fd) != 1)
    return Fail(e, "fd is not owned by this broker or already closed");
  ::close(fd);
  return Undefined(e);
}
napi_value Watch(napi_env e, napi_callback_info info) {
  size_t n = 2;
  napi_value a[2];
  napi_get_cb_info(e, info, &n, a, nullptr, nullptr);
  auto *c = n == 2 ? Conn(e, a[0]) : nullptr;
  napi_valuetype cbType = napi_undefined;
  if (!c || c->fd < 0 || napi_typeof(e, a[1], &cbType) != napi_ok ||
      cbType != napi_function)
    return Fail(e, "watch expects connection and callback function");
  StopWatch(c);
  uv_loop_t *loop = nullptr;
  if (napi_get_uv_event_loop(e, &loop) != napi_ok || !loop)
    return Fail(e, "uv event loop unavailable");
  auto *ctx = new PollContext{};
  ctx->env = e;
  ctx->active = true;
  ctx->handle.data = ctx;
  if (napi_create_reference(e, a[1], 1, &ctx->callbackRef) != napi_ok) {
    delete ctx;
    return Fail(e, "failed to retain watch callback");
  }
  if (uv_poll_init(loop, &ctx->handle, c->fd) != 0) {
    napi_delete_reference(e, ctx->callbackRef);
    delete ctx;
    return Fail(e, "uv_poll_init failed");
  }
  if (uv_poll_start(&ctx->handle, UV_READABLE, OnPollReadable) != 0) {
    ctx->active = false;
    napi_delete_reference(e, ctx->callbackRef);
    ctx->callbackRef = nullptr;
    uv_close(reinterpret_cast<uv_handle_t *>(&ctx->handle),
             DestroyPollContext);
    return Fail(e, "uv_poll_start failed");
  }
  c->poll = ctx;
  return Undefined(e);
}
napi_value Unwatch(napi_env e, napi_callback_info info) {
  size_t n = 1;
  napi_value a[1];
  napi_get_cb_info(e, info, &n, a, nullptr, nullptr);
  auto *c = n == 1 ? Conn(e, a[0]) : nullptr;
  if (!c)
    return Fail(e, "invalid connection");
  StopWatch(c);
  return Undefined(e);
}
napi_value Close(napi_env e, napi_callback_info info) {
  size_t n = 1;
  napi_value a[1];
  napi_get_cb_info(e, info, &n, a, nullptr, nullptr);
  auto *c = n == 1 ? Conn(e, a[0]) : nullptr;
  if (!c)
    return Fail(e, "invalid connection");
  StopWatch(c);
  if (c->fd >= 0) {
    ::close(c->fd);
    c->fd = -1;
  }
  return Undefined(e);
}
template <napi_callback Callback>
napi_value Safe(napi_env e, napi_callback_info info) {
  try {
    return Callback(e, info);
  } catch (const std::exception &failure) {
    return Fail(e, failure.what());
  } catch (...) {
    return Fail(e, "unknown broker failure");
  }
}
napi_value Init(napi_env e, napi_value exports) {
  auto *s = new State;
  if (napi_add_env_cleanup_hook(e, FinalizeState, s) != napi_ok) {
    delete s;
    return Fail(e, "cleanup registration failed");
  }
  const struct {
    const char *name;
    napi_callback fn;
  } methods[] = {{"connect", Safe<Connect>},
                 {"receive", Safe<Receive>},
                 {"send", Safe<Send>},
                 {"watch", Safe<Watch>},
                 {"unwatch", Safe<Unwatch>},
                 {"closeFd", Safe<CloseFd>},
                 {"close", Safe<Close>}};
  for (auto m : methods) {
    napi_value fn;
    napi_create_function(e, m.name, NAPI_AUTO_LENGTH, m.fn, s, &fn);
    napi_set_named_property(e, exports, m.name, fn);
  }
  return exports;
}
} // namespace
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
