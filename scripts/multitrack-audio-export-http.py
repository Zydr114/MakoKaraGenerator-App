#!/usr/bin/env python3
"""Real MDX cascade and multitrack HTTP acceptance against an isolated matched deployment."""
import argparse
from array import array
import hashlib
import importlib.util
import json
import math
import shutil
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('audio_http', ROOT / 'scripts/export-audio-normalization-http.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
check, native = base.check, base.native


def probe(args, path):
    return json.loads(native([args.ffprobe, '-v', 'error', '-count_frames', '-show_streams', '-of', 'json', str(path)]))['streams']


def verify(args, path, audio_count):
    streams = probe(args, path)
    picture = [stream for stream in streams if stream['codec_type'] == 'video']
    audio = [stream for stream in streams if stream['codec_type'] == 'audio']
    check(len(picture) == 1 and int(picture[0]['nb_read_frames']) == 72, 'exact encoded frame count')
    check(len(audio) == audio_count, 'actual audio stream count')
    check(all(abs(float(stream['duration']) - 3) <= .05 for stream in audio), 'every audio stream matches frame plan')
    native([args.ffmpeg, '-v', 'error', '-xerror', '-i', str(path), '-map', '0', '-f', 'null', '-'])
    video_hash = native([args.ffmpeg, '-v', 'error', '-i', str(path), '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-'])
    for index in range(audio_count):
        pcm = native([args.ffmpeg, '-v', 'error', '-i', str(path), '-map', f'0:a:{index}',
                      '-c:a', 'pcm_f32le', '-f', 'f32le', '-'])
        samples = array('f')
        samples.frombytes(pcm)
        if sys.byteorder != 'little':
            samples.byteswap()
        check(abs(len(samples) // 2 - 132300) <= 2048, 'decoded samples match frame plan')
        check(all(math.isfinite(value) and abs(value) < 1 for value in samples), 'decoded audio has peak headroom')
    return video_hash.decode().strip(), [stream.get('tags', {}).get('handler_name') for stream in audio]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--models', type=Path, required=True)
    parser.add_argument('--audio', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--ffmpeg', default=shutil.which('ffmpeg'))
    parser.add_argument('--ffprobe', default=shutil.which('ffprobe'))
    parser.add_argument('--download-model', action='store_true', help='Download KARA 2 through its catalog URL')
    parser.add_argument('--timeout', type=int, default=600)
    args = parser.parse_args()
    if not args.ffmpeg or not args.ffprobe:
        parser.error('FFmpeg and FFprobe are required')
    args.ffmpeg, args.ffprobe = str(Path(args.ffmpeg).resolve()), str(Path(args.ffprobe).resolve())
    args.dist = args.dist.resolve()
    args.out.mkdir(parents=True, exist_ok=False)
    manifest = (args.dist / 'deployment.json').read_bytes()
    summary = {'exports': [], 'stage': 'starting', 'passed': False,
               'sourceCommit': json.loads(manifest)['sourceCommit'],
               'deploymentManifestSha256': hashlib.sha256(manifest).hexdigest()}
    try:
        with tempfile.TemporaryDirectory(prefix='mako-multitrack-http-') as temporary:
            profile = Path(temporary)
            audio = profile / 'input.wav'
            source = ['-i', str(args.audio)] if args.audio else ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100']
            native([args.ffmpeg, '-v', 'error', *source, '-t', '9', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', str(audio)])
            with base.Session(args, profile) as session:
                caps = session.request('GET', '/api/v1/export-capabilities')
                check(caps['audioMatrixAvailable'] and caps['rubberBandAvailable'], 'actual audio matrix and rubberband capabilities')
                catalog = session.request('GET', '/api/v1/audio-models')['models']
                for model in catalog:
                    file = args.models / ('UVR-MDX-NET-Inst_HQ_3.onnx' if model['model']['stage'] == 'stage1' else 'UVR_MDXNET_KARA_2.onnx')
                    source_bytes = file.read_bytes()
                    check(hashlib.sha256(source_bytes).hexdigest() == model['model']['sha256'], 'local model full SHA-256')
                    route = '/api/v1/audio-models/' + model['model']['id']
                    if args.download_model and model['model']['stage'] == 'stage2':
                        result = session.request('POST', route + '/download', metadata=False)
                        summary['downloadedModel'] = model['model']['id']
                    else:
                        result = session.request('POST', route + '/content',
                            raw=source_bytes, content_type='application/octet-stream', metadata=False)
                    check(result['available'], 'model imported and verified')
                session.request('POST', '/api/v1/audio-models/uvr-inst-hq3/content', raw=b'invalid-model',
                    content_type='application/octet-stream', metadata=False, status=422)
                asset = session.upload('input.wav', audio.read_bytes(), 'audio/wav')
                project = session.request('POST', '/api/v1/project-sessions', status=201, value={
                    'name': 'multitrack acceptance', 'audioAssetId': asset,
                    'composition': {'canvasWidth': 320, 'canvasHeight': 180, 'frameRateNumerator': 24,
                                    'frameRateDenominator': 1, 'outputDurationUs': 3000000}})
                path = '/api/v1/project-sessions/' + project['projectSessionId'] + '/export-jobs'
                matrix = {'outputMode': 'multitrack', 'stage1ModelId': 'uvr-inst-hq3', 'stage2ModelId': 'uvr-kara2',
                          'backingGainDb': -3, 'guideGainDb': -18,
                          'tracks': [{'recipe': recipe, 'semitones': tone} for tone in [0, 2]
                                     for recipe in ['original', 'backing', 'instrumental', 'guide']]}
                plan = session.request('POST', '/api/v1/audio-export-plan', value=matrix, metadata=False)
                check(plan['videoRenderCount'] == 1 and len(plan['stemShifts']) == 3, 'minimal shared execution plan')
                request = {'expectedRevision': project['projectRevision'], 'format': 'opaqueMp4',
                           'includeAudio': True, 'renderBackend': 'cpu', 'audioMatrix': matrix}
                cancelled = session.request('POST', path, status=202, value=request)
                cancel_path = '/api/v1/jobs/' + cancelled['jobId']
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline:
                    current = session.request('GET', cancel_path)
                    if (current.get('progress') or {}).get('stage') == 'separating-vocals':
                        break
                    time.sleep(.2)
                else:
                    raise AssertionError('first separation phase was not observed')
                session.request('POST', cancel_path + '/cancel', value=session.metadata(), metadata=False)
                cancelled = session.wait(cancelled, expected='cancelled')
                check(not cancelled.get('exportResult'), 'cancelled task publishes no output')
                check(not list((profile / 'state/audio-export').glob('task-*')), 'cancelled task scratch drained')
                summary['cancelledDuringSeparation'] = True
                for mode, fmt in [('multitrack', 'opaqueMp4'), ('separateFiles', 'opaqueMp4'), ('multitrack', 'transparentProRes4444')]:
                    summary['stage'] = mode + '-' + fmt
                    print(summary['stage'], flush=True)
                    matrix['outputMode'] = mode
                    accepted = session.request('POST', path, status=202, value={
                        'expectedRevision': project['projectRevision'], 'format': fmt, 'includeAudio': True,
                        'renderBackend': 'cpu', 'audioMatrix': matrix})
                    terminal = session.wait(accepted)
                    job = '/api/v1/jobs/' + terminal['jobId']
                    report = session.request('GET', job + '/export-result')
                    check(report['audioMatrix']['plan']['videoRenderCount'] == 1, 'report single video render')
                    check(len(report['audioMatrix']['tracks']) == 8, 'report every selected recipe and pitch')
                    target = profile / ('output.zip' if mode == 'separateFiles' else 'output.mp4' if fmt == 'opaqueMp4' else 'output.mov')
                    size, digest = base.download(session, job + '/export-content', target)
                    check(size == report['mediaSize'] and digest == report['sha256'], 'published artifact full identity')
                    if mode == 'separateFiles':
                        hashes = []
                        with zipfile.ZipFile(target) as archive:
                            check(len(archive.infolist()) == 8, 'eight independent videos in ZIP')
                            for index, (entry, file) in enumerate(zip(archive.infolist(), report['audioMatrix']['files'])):
                                check(entry.filename == file['fileName'], 'ZIP filename matches report')
                                extracted = profile / f'video-{index}.mp4'
                                data = archive.read(entry)
                                check(len(data) == file['sizeBytes'] and hashlib.sha256(data).hexdigest() == file['sha256'],
                                      'ZIP entry matches report identity')
                                extracted.write_bytes(data)
                                digest_video, titles = verify(args, extracted, 1)
                                check(titles == [report['audioMatrix']['tracks'][index]['title']], 'ZIP video track title')
                                hashes.append(digest_video)
                        check(len(set(hashes)) == 1, 'independent outputs share identical encoded video packets')
                    else:
                        _, titles = verify(args, target, 8)
                        check(titles == [item['title'] for item in report['audioMatrix']['tracks']], 'track titles match the matrix')
                    summary['exports'].append({'mode': mode, 'format': fmt, 'tracks': 8, 'frames': 72, 'bytes': size, 'sha256': digest})
                summary.update(passed=True, stage='complete', http=session.evidence)
            summary['http'] = session.evidence
    finally:
        (args.out / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
