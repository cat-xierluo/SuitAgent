"""通过 SuitAgent CLI 调用本机工作区。"""
import json
import os
import subprocess

from pathlib import Path

with Path(__file__).with_name('commands.v1.json').open(encoding='utf-8') as f:
    _CATALOG = json.load(f)

_OPERATIONS = frozenset(_CATALOG)
_CONFIRMED = {op for op, detail in _CATALOG.items() if detail['effect'] == 'request'}
_ERROR_CODES = frozenset(('access_denied', 'usage', 'unknown_operation', 'invalid_json',
                          'invalid_payload', 'unsupported_protocol', 'workspace_unavailable',
                          'operation_failed', 'check_delivery', 'credential_input', 'catalog_error'))


def _check_object_keys(payload):
    # json.dumps otherwise silently converts non-string dictionary keys, which
    # can change a literal field ID or collapse distinct keys in a JSON object.
    pending = [payload]
    seen = set()
    while pending:
        value = pending.pop()
        if not isinstance(value, (dict, list, tuple)) or id(value) in seen:
            continue
        seen.add(id(value))
        if isinstance(value, dict):
            if any(not isinstance(key, str) for key in value):
                raise ValueError('JSON object keys must be strings')
            pending.extend(value.values())
        else:
            pending.extend(value)
    # The serializer below still validates values and rejects circular inputs.


class SuitAgentError(Exception):
    def __init__(self, message, code=None, reason=None):
        super().__init__(message)
        self.code = code
        self.reason = reason


class SuitAgent:
    def __init__(self, executable=None, home=None, demo=False, delegated=False):
        executable = executable if executable is not None else os.environ.get('SUITAGENT_CLI') or 'suitagent'
        if not isinstance(executable, str) or not executable or (executable != 'suitagent' and not os.path.isabs(executable)):
            raise ValueError('executable must be an absolute path or suitagent')
        if home is not None and (not isinstance(home, str) or not os.path.isabs(home)):
            raise ValueError('home must be an absolute path')
        if not isinstance(demo, bool):
            raise TypeError('demo must be boolean')
        if not isinstance(delegated, bool):
            raise TypeError('delegated must be boolean')
        self.executable, self.home, self.demo = executable, home, demo
        self.delegated = delegated

    def call(self, op, payload=None):
        if not isinstance(op, str) or op not in _OPERATIONS:
            raise ValueError('operation is not allowed')
        if payload is None:
            payload = {}
        if not isinstance(payload, dict):
            raise TypeError('payload must be a JSON object')
        if op in _CONFIRMED and payload.get('confirm') is not True:
            raise ValueError('explicit confirmation required')
        if op == 'connection.generate' and any(not isinstance(payload.get(k), str) or not payload[k] for k in ('approvalId', 'sourceStamp')):
            raise ValueError('preview approvalId and sourceStamp required')
        _check_object_keys(payload)
        try:
            data = json.dumps(payload, ensure_ascii=True, allow_nan=False)
        except (ValueError, TypeError, OverflowError):
            raise ValueError('payload must be a JSON object') from None
        env = os.environ.copy()
        if self.home is not None:
            env['SUITAGENT_HOME'] = self.home
        args = [self.executable, '--protocol', '1']
        if self.demo:
            args.append('--demo')
        if self.delegated:
            args.append('--delegated')
        args.extend([op, '-'])
        try:
            result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8', env=env, check=False)
        except (OSError, UnicodeError):
            raise SuitAgentError('无法启动或读取 SuitAgent CLI') from None
        if result.returncode != 0:
            reason = None
            try:
                failure = json.loads(result.stderr)
                if isinstance(failure, dict) and failure.get('ok') is False and failure.get('code') in _ERROR_CODES:
                    reason = failure['code']
            except (ValueError, TypeError):
                pass
            raise SuitAgentError('CLI 调用失败', result.returncode, reason)
        try:
            reply = json.loads(result.stdout, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        except (ValueError, TypeError):
            raise SuitAgentError('CLI 返回无效 JSON') from None
        if not isinstance(reply, dict) or reply.get('ok') is not True or reply.get('protocol') != 1 or not isinstance(reply.get('version'), str) or reply.get('op') != op or 'result' not in reply:
            raise SuitAgentError('CLI 返回结构无效')
        return reply['result']

    @staticmethod
    def schema(op=None):
        """Local contract only. Use capabilities() for current authorization."""
        if op is not None and op not in _OPERATIONS:
            raise ValueError('operation is not allowed')
        return json.loads(json.dumps(_CATALOG if op is None else _CATALOG[op]))

    def capabilities(self): return self.call('capabilities')
    def matters(self): return self.call('matter.list')
    def matter(self, id): return self.call('matter.get', {'id': id})
    def connections(self): return self.call('connection.list')
    def models(self, payload): return self.call('connection.models', payload)
    def preview_connection(self, payload): return self.call('connection.preview', payload)
    def generate_connection(self, payload): return self.call('connection.generate', payload)
