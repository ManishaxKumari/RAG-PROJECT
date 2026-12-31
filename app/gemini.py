"""Google Gemini embeddings and answers, over the REST API."""
import logging
import time
from functools import lru_cache
import httpx
from app.config import settings

log = logging.getLogger(__name__)
BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/'
RETRY_STATUS = {429, 500, 503}
RETRY_DELAYS = (2, 5, 15)  # The free tier has per-minute limits.


@lru_cache(maxsize=1)
def http():
    key = settings().gemini_api_key
    if not key:
        raise RuntimeError('GEMINI_API_KEY is missing from .env')
    # Send the key as a header so it never appears in logged URLs.
    return httpx.Client(headers={'x-goog-api-key': key}, timeout=60)


def post(path, body):
    for delay in (*RETRY_DELAYS, None):
        # Join by hand: httpx would read 'model:method' as a URL scheme.
        resp = http().post(BASE_URL + path, json=body)
        if resp.status_code not in RETRY_STATUS or delay is None:
            break
        log.warning('Gemini returned %s; retrying in %ss', resp.status_code, delay)
        time.sleep(delay)
    if resp.is_error:
        raise RuntimeError(f'Gemini request failed ({resp.status_code}): {resp.text[:500]}')
    return resp.json()


def embed(text):
    s = settings()
    data = post(f'{s.gemini_embed_model}:embedContent',
                {'content': {'parts': [{'text': text}]}, 'outputDimensionality': s.embed_dim})
    return data['embedding']['values']


def generate(system, prompt):
    # The token limit also covers the model's thinking, so it is higher than Bedrock's.
    data = post(f'{settings().gemini_chat_model}:generateContent',
                {'systemInstruction': {'parts': [{'text': system}]},
                 'contents': [{'role': 'user', 'parts': [{'text': prompt}]}],
                 'generationConfig': {'maxOutputTokens': 2048}})
    candidate = (data.get('candidates') or [{}])[0]
    parts = candidate.get('content', {}).get('parts', [])
    text = ''.join(p.get('text', '') for p in parts if not p.get('thought'))
    if not text:
        reason = candidate.get('finishReason') or data.get('promptFeedback', {}).get('blockReason')
        raise RuntimeError(f'Gemini returned no answer (reason: {reason})')
    return text
