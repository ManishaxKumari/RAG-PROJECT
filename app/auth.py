"""One shared password for the whole app, set with APP_PASSWORD.

Without a password the app only answers requests from the computer it runs on.
"""
import hashlib
import hmac
import time
from collections import deque
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from app.config import settings

COOKIE = 'atlas_session'
SESSION_SECONDS = 7 * 24 * 3600
MIN_PASSWORD_LENGTH = 12
MAX_FAILURES_PER_MINUTE = 20
PUBLIC_PATHS = {'/login', '/health/live', '/static/css/styles.css'}
LOCAL_HOSTS = {'127.0.0.1', '::1'}

router = APIRouter()
templates = Jinja2Templates(directory=Path(__file__).resolve().parent / 'templates')
_failures = deque()


@lru_cache(maxsize=1)
def _signing_key(password: str) -> bytes:
    # Derived from the password, so changing the password signs everyone out.
    return hashlib.scrypt(password.encode(), salt=b'atlas-session-v1', n=2**14, r=8, p=1)


def _sign(expires: str) -> str:
    return hmac.new(_signing_key(settings().app_password), expires.encode(), hashlib.sha256).hexdigest()


def _valid_session(token: str) -> bool:
    expires, _, signature = token.partition('.')
    if not (expires.isascii() and expires.isdigit() and len(expires) < 12 and signature.isascii()):
        return False
    return hmac.compare_digest(signature, _sign(expires)) and int(expires) > time.time()


async def require_password(request: Request, call_next):
    path = request.url.path
    if path == '/health/live':
        return await call_next(request)
    password = settings().app_password
    if not password:
        if request.client and request.client.host in LOCAL_HOSTS:
            return await call_next(request)
        return PlainTextResponse('Atlas is locked. Set APP_PASSWORD to open it.', status_code=503)
    if len(password) < MIN_PASSWORD_LENGTH:
        return PlainTextResponse(f'Atlas is locked. APP_PASSWORD needs at least {MIN_PASSWORD_LENGTH} characters.', status_code=503)
    if path in PUBLIC_PATHS or _valid_session(request.cookies.get(COOKIE, '')):
        response = await call_next(request)
        if not path.startswith('/static/'):
            response.headers['Cache-Control'] = 'no-store'
        return response
    if path.startswith('/api/') and path != '/api/docs':
        return JSONResponse({'detail': 'Sign in to continue.'}, status_code=401)
    return RedirectResponse('/login', status_code=303)


def _login_page(request: Request, error: str = '', status: int = 200):
    return templates.TemplateResponse('login.html', {'request': request, 'error': error}, status_code=status)


@router.get('/login', response_class=HTMLResponse, include_in_schema=False)
def login_page(request: Request):
    if not settings().app_password or _valid_session(request.cookies.get(COOKIE, '')):
        return RedirectResponse('/', status_code=303)
    return _login_page(request)


@router.post('/login', include_in_schema=False)
async def login(request: Request):
    expected = settings().app_password
    if not expected:
        return RedirectResponse('/', status_code=303)
    now = time.monotonic()
    while _failures and now - _failures[0] > 60:
        _failures.popleft()
    if len(_failures) >= MAX_FAILURES_PER_MINUTE:
        return _login_page(request, 'Too many wrong attempts. Wait a minute, then try again.', 429)
    body = b''
    async for part in request.stream():
        body += part
        if len(body) > 4096:
            return _login_page(request, 'That password isn’t right.', 401)
    given = parse_qs(body.decode('utf-8', 'replace')).get('password', [''])[0]
    if not hmac.compare_digest(given.encode(), expected.encode()):
        _failures.append(now)
        return _login_page(request, 'That password isn’t right.', 401)
    expires = str(int(time.time()) + SESSION_SECONDS)
    response = RedirectResponse('/', status_code=303)
    https = request.url.scheme == 'https' or request.headers.get('x-forwarded-proto', '').startswith('https')
    response.set_cookie(COOKIE, f'{expires}.{_sign(expires)}', max_age=SESSION_SECONDS,
                        httponly=True, samesite='lax', secure=https)
    return response


@router.post('/logout', include_in_schema=False)
def logout():
    response = RedirectResponse('/login', status_code=303)
    response.delete_cookie(COOKIE)
    return response
