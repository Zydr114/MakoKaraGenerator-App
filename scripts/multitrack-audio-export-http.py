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
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('audio_http', ROOT / 'scripts/export-audio-normalization-http.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
check, native = base.check, base.native


def probe(args, path):
    return json.loads(native([args.ffprobe, '-v', 'error', '-count_frames', '-show_streams', '-of', 'json', str(path)]))['streams']


def verify(args, path, audio_count, expected_hz=None):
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
        if expected_hz is not None:
            # Count rising zero crossings on the left channel away from AAC and clip boundaries.
            hz = sum(samples[i - 2] < 0 <= samples[i] for i in range(88200, 176400, 2))
            check(abs(hz - expected_hz) <= 4, f'decoded pitch {hz} Hz, expected {expected_hz:.2f} Hz')
        check(abs(len(samples) // 2 - 132300) <= 2048, 'decoded samples match frame plan')
        check(all(math.isfinite(value) and abs(value) < 1 for value in samples), 'decoded audio has peak headroom')
    return video_hash.decode().strip(), [stream.get('tags', {}).get('handler_name') for stream in audio], [stream['disposition']['default'] for stream in audio]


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
                def prepare_model(stage):
                    model = next(item['model'] for item in catalog if item['model']['stage'] == stage)
                    name = 'UVR-MDX-NET-Inst_HQ_3.onnx' if stage == 'stage1' else 'UVR_MDXNET_KARA_2.onnx'
                    source_bytes = (args.models / name).read_bytes()
                    check(hashlib.sha256(source_bytes).hexdigest() == model['sha256'], 'local model full SHA-256')
                    route = '/api/v1/audio-models/' + model['id']
                    if args.download_model and stage == 'stage2':
                        result = session.request('POST', route + '/download', metadata=False)
                        summary['downloadedModel'] = model['id']
                    else:
                        result = session.request('POST', route + '/content',
                            raw=source_bytes, content_type='application/octet-stream', metadata=False)
                    check(result['available'], 'model prepared and verified')

                catalog = session.request('GET', '/api/v1/audio-models')['models']
                asset = session.upload('input.wav', audio.read_bytes(), 'audio/wav')
                project = session.request('POST', '/api/v1/project-sessions', status=201, value={
                    'name': 'multitrack acceptance', 'audioAssetId': asset,
                    'composition': {'canvasWidth': 320, 'canvasHeight': 180, 'frameRateNumerator': 24,
                                    'frameRateDenominator': 1, 'outputDurationUs': 3000000}})
                path = '/api/v1/project-sessions/' + project['projectSessionId'] + '/export-jobs'
                direct = {'outputMode': 'multitrack', 'tracks': [{'recipe': 'original', 'semitones': -3}]}
                direct_plan = session.request('POST', '/api/v1/audio-export-plan', value=direct, metadata=False)
                check(not direct_plan['separationStages'] and direct_plan['stemShifts'] == [
                    {'stem': 'mix', 'semitones': -3}], 'shifted original uses only the mix')
                accepted = session.request('POST', path, status=202, value={
                    'expectedRevision': project['projectRevision'], 'format': 'opaqueMp4', 'includeAudio': True,
                    'renderBackend': 'cpu', 'audioMatrix': direct})
                job = '/api/v1/jobs/' + session.wait(accepted)['jobId']
                report = session.request('GET', job + '/export-result')['audioMatrix']
                check(report['plan'] == direct_plan and not report.get('separationDevice'), 'export before importing models')
                target = profile / 'direct.mp4'
                base.download(session, job + '/export-content', target)
                verify(args, target, 1, None if args.audio else 440 * 2 ** (-3 / 12))
                summary['exportedWithoutModels'] = True

                prepare_model('stage1')
                session.request('POST', '/api/v1/audio-models/uvr-inst-hq3/content', raw=b'invalid-model',
                    content_type='application/octet-stream', metadata=False, status=422)
                matrix = {'outputMode': 'multitrack', 'stage1ModelId': 'uvr-inst-hq3', 'stage2ModelId': 'uvr-kara2',
                          'backingGainDb': -3, 'guideGainDb': -18,
                          'tracks': [{'recipe': recipe, 'semitones': tone} for tone in [0, 2]
                                     for recipe in ['original', 'backing', 'instrumental', 'guide']]}
                plan = session.request('POST', '/api/v1/audio-export-plan', value=matrix, metadata=False)
                check(plan['videoRenderCount'] == 1 and len(plan['stemShifts']) == 4, 'minimal shared execution plan')
                simple = {'outputMode': 'separateFiles', 'tracks': [
                    {'recipe': 'original', 'semitones': -3}, {'recipe': 'original', 'semitones': 0},
                    {'recipe': 'instrumental', 'semitones': 0}]}
                simple_plan = session.request('POST', '/api/v1/audio-export-plan', value=simple, metadata=False)
                check(simple_plan['separationStages'] == ['stage1'] and simple_plan['stemShifts'] == [
                    {'stem': 'mix', 'semitones': -3}], 'accompaniment alone needs stage 1')
                summary['originalMinusThreePlan'] = simple_plan
                request = {'expectedRevision': project['projectRevision'], 'format': 'opaqueMp4',
                           'includeAudio': True, 'renderBackend': 'cpu', 'audioMatrix': simple}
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
                terminal = session.wait(session.request('POST', path, status=202, value=request))
                result = session.request('GET', '/api/v1/jobs/' + terminal['jobId'] + '/export-result')
                check(result['audioMatrix']['plan'] == simple_plan, 'the real Stage 1-only export uses the requested plan')
                check(len(result['audioMatrix']['files']) == 3, 'all three videos produced without KARA 2')
                summary['exportedWithoutStage2Model'] = True
                prepare_model('stage2')
                for mode, fmt in [('multitrack', 'opaqueMp4'), ('separateFiles', 'opaqueMp4'), ('multitrack', 'transparentProRes4444')]:
                    summary['stage'] = mode + '-' + fmt
                    print(summary['stage'], flush=True)
                    matrix['outputMode'] = mode
                    if mode == 'multitrack':
                        matrix['defaultTrack'] = matrix['tracks'][2]
                    else:
                        matrix.pop('defaultTrack', None)
                    accepted = session.request('POST', path, status=202, value={
                        'expectedRevision': project['projectRevision'], 'format': fmt, 'includeAudio': True,
                        'renderBackend': 'cpu', 'audioMatrix': matrix})
                    terminal = session.wait(accepted)
                    job = '/api/v1/jobs/' + terminal['jobId']
                    report = session.request('GET', job + '/export-result')
                    check(report['audioMatrix']['plan']['videoRenderCount'] == 1, 'report single video render')
                    check(len(report['audioMatrix']['tracks']) == 8, 'report every selected recipe and pitch')
                    if mode == 'separateFiles':
                        check(report['audioMatrix']['fileSet'] == 'files-v1', 'independent video files')
                        session.request('GET', job + '/export-content', status=404)
                        session.request('GET', job + '/export-files/missing.mp4', status=404)
                        files = report['audioMatrix']['files']
                        check(len(files) == 8, 'eight listed videos')
                        hashes = []
                        size = 0
                        signatures = []
                        for index, file in enumerate(files):
                            extracted = profile / file['fileName']
                            route = job + '/export-files/' + quote(file['fileName'], safe='')
                            length, file_digest = base.download(session, route, extracted)
                            check(length == file['sizeBytes'] and file_digest == file['sha256'], 'file content matches report identity')
                            digest_video, titles, defaults = verify(args, extracted, 1)
                            check(titles == [report['audioMatrix']['tracks'][index]['title']] and defaults == [1], 'independent video audio metadata')
                            hashes.append(digest_video)
                            size += length
                            signatures.append(f"{file['fileName']}\t{length}\t{file_digest}")
                        digest = hashlib.sha256('\n'.join(signatures).encode()).hexdigest()
                        check(len(set(hashes)) == 1, 'independent outputs share identical encoded video packets')
                    else:
                        target = profile / ('output.mp4' if fmt == 'opaqueMp4' else 'output.mov')
                        size, digest = base.download(session, job + '/export-content', target)
                        _, titles, defaults = verify(args, target, 8)
                        check(titles == [item['title'] for item in report['audioMatrix']['tracks']], 'track titles match the matrix')
                        check(defaults == [0, 0, 1, 0, 0, 0, 0, 0], 'unique chosen default retains track order')
                    check(size == report['mediaSize'] and digest == report['sha256'], 'published artifact full identity')
                    summary['exports'].append({'mode': mode, 'format': fmt, 'tracks': 8, 'frames': 72, 'bytes': size, 'sha256': digest})
                summary.update(passed=True, stage='complete', http=session.evidence)
            summary['http'] = session.evidence
    finally:
        (args.out / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
