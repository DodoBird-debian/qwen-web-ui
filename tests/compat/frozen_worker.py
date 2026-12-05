"""Loopback RunPod fixture using the archived parser, handler and image encoder."""

import hashlib
import json
import logging
import random
import re
import sys
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageDraw

# Stdout is reserved for announcing the fixture's listening port.
with redirect_stdout(sys.stderr):
    import handler
from qwen_worker.config import Settings
from qwen_worker.memory import GIB
from qwen_worker.service import ImageService
from qwen_worker.images import encode_image

sys.path.insert(0, 'tests')
from test_fail_closed import fake_pipe, RequestPreflight
logging.disable(logging.CRITICAL)

def pixels(prompt, width, height, generator, **kwargs):
    seeds = generator if isinstance(generator, list) else [generator]
    if prompt.startswith('Inline cap fixture'):
        images = [Image.frombytes('RGBA', (width, height),
                  random.Random(seed).randbytes(width * height * 4)) for seed in seeds]
    else:
        images = []
        for seed in seeds:
            color = hashlib.sha256(f'{prompt}:{seed}'.encode()).digest()
            image = Image.new('RGBA', (width, height))
            if 'RGBA image with transparency' in prompt:
                ImageDraw.Draw(image).rectangle((width//4, height//4, 3*width//4, 3*height//4), fill=(*color[:3],255))
            else:
                image.paste((*color[:3],255), (0,0,width,height))
            images.append(image)
    return SimpleNamespace(images=images)

base_settings = Settings(model_id="Qwen/Qwen-Image-2.1",
                         model_revision="790c92633540aa0cb11d9abf19eb46d861714758")
handler._service = ImageService(pixels, lambda seed: seed, base_settings,
                                memory_budget=lambda: 78 * GIB,
                                preflight=RequestPreflight(fake_pipe()))
jobs = {}
seen = []

def fail_one_encoding(image, output_format, quality, seed, **options):
    if seed == 81:
        raise OSError("Fixture could not encode seed 81")
    return encode_image(image, output_format, quality, seed, **options)


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def answer(self, value, code=200):
        data = json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', len(data))
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        if self.headers.get('Authorization') != 'Bearer fixture-old-key':
            return self.answer({'error': 'fixture authorization'}, 401)
        if self.path != '/v2/frozen-fixture/run':
            return self.answer({'error': 'fixture route'}, 404)
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        job_id = 'frozen-' + str(len(jobs) + 1)
        inputs = data['input']
        job = {'id': job_id, 'input': inputs}
        if inputs['prompt'] == 'Partial delivery fixture':
            with patch("qwen_worker.service.encode_image", side_effect=fail_one_encoding):
                result = handler.handler(job)
        else:
            result = handler.handler(job)
        seen.append({
            **{key: val for key,val in inputs.items() if key != 'images'},
            'images': len(inputs.get('images', [])),
            'allowed_keys': sorted(inputs),
            'seeds': [str(item['seed']) for item in result.get('images', [])],
            'output': [{k: item[k] for k in ('width', 'height', 'mime_type')}
                       for item in result.get('images', [])],
            'response_bytes': len(json.dumps(result).encode()),
            'model': result.get('model'),
            'revision': result.get('revision'),
            'parameters': result.get('parameters'),
            'error': result.get('error'),
        })
        output = ({'status':'FAILED','error': result['error']} if 'error' in result
                  else {'status':'COMPLETED','output': result})
        jobs[job_id] = {'id':job_id,**output}
        self.answer({'id': job_id, 'status':'IN_QUEUE'})
    def do_GET(self):
        if self.path == '/fixture-records':
            return self.answer(seen)
        if self.headers.get('Authorization') != 'Bearer fixture-old-key':
            return self.answer({'error': 'fixture authorization'}, 401)
        if self.path == '/v2/frozen-fixture/health':
            return self.answer({'jobs': {'failed': 0, 'inProgress': 0}, 'workers': {'ready': 1}})
        match = re.fullmatch(r'/v2/frozen-fixture/status/(frozen-[0-9]+)', self.path)
        if match and match[1] in jobs:
            return self.answer(jobs[match[1]])
        self.answer({'error': 'not found'}, 404)

server = HTTPServer(('127.0.0.1',0),Fixture)
print(server.server_port,flush=True)
server.serve_forever()
