"""Approved UNO update. Secrets stay in .env files or memory, never run payloads."""
import base64
import hashlib
import io
import json
import pathlib
import re
import subprocess
import time
import urllib.request
import uuid
import paramiko

ROOT = pathlib.Path(__file__).resolve().parents[2]
REPORT = ROOT / '3-services/results/cloudru-deploy/deployment.json'
env = json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('util').parseEnv(require('fs').readFileSync('.env','utf8'))))"], cwd=ROOT))

def api(method, endpoint, body=None):
    request = urllib.request.Request('https://console.uno.place' + endpoint,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + env['UNO_API_KEY'], 'Content-Type': 'application/json', 'User-Agent': 'node'}, method=method)
    with urllib.request.urlopen(request, timeout=65) as response:
        return json.load(response)

def run(script, step):
    result = api('POST', '/api/v1/boxes/4586/run', {'script': script, 'timeout_s': 180, 'wait_s': 1,
        'idempotency_key': 'cloudru-' + step + '-' + stamp})
    rid = result.get('run_id') or result.get('id')
    for _ in range(90):
        if result.get('exit_code') is not None:
            if result['exit_code'] != 0:
                raise RuntimeError('UNO command failed: ' + step)
            return result
        time.sleep(2)
        result = api('GET', f'/api/v1/boxes/4586/runs/{rid}')
    raise RuntimeError('UNO command timed out: ' + step)

stamp = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + uuid.uuid4().hex[:6]
private_name = 'CLOUDRU_DEPLOY_SSH_PRIVATE_B64'
if env.get(private_name):
    key = paramiko.RSAKey.from_private_key(io.StringIO(base64.b64decode(env[private_name]).decode()))
else:
    key = paramiko.RSAKey.generate(3072)
    key_text = io.StringIO()
    key.write_private_key(key_text)
    with (ROOT / '.env').open('a', encoding='utf8') as file:
        file.write('\n# Temporary deployment SSH private key; stored only here.\n' + private_name + '=' + base64.b64encode(key_text.getvalue().encode()).decode() + '\n')
public_key = key.get_name() + ' ' + key.get_base64() + ' cloudru-deploy-temporary'
report = {'stamp': stamp, 'url': 'https://idea-backlog-2786.uno4.me/', 'box': 4586}
client = None
installed = False

try:
    result = run("set -eu\nmkdir -p ~/.ssh\nchmod 700 ~/.ssh\nprintf '%s\\n' '" + public_key + "' >> ~/.ssh/authorized_keys\nchmod 600 ~/.ssh/authorized_keys\nsudo cat /etc/ssh/ssh_host_ed25519_key.pub\n", 'access')
    installed = True
    host_line = next(line for line in result.get('stdout', '').splitlines() if line.startswith('ssh-ed25519 '))
    host_key = paramiko.Ed25519Key(data=base64.b64decode(host_line.split()[1]))
    box = api('GET', '/api/v1/boxes/4586')
    host, port = box['ssh_host'], box['ssh_port']
    client = paramiko.SSHClient()
    client.get_host_keys().add(f'[{host}]:{port}', 'ssh-ed25519', host_key)
    client.connect(host, port=port, username=box['ssh_user'], pkey=key, timeout=25, allow_agent=False, look_for_keys=False)
    print('SSH connected; server host key verified against UNO.', flush=True)

    def ssh(command):
        stdin, stdout, stderr = client.exec_command(command, timeout=240)
        output = stdout.read().decode()
        status = stdout.channel.recv_exit_status()
        if status != 0:
            raise RuntimeError('Remote deployment step failed (output hidden for secret safety).')
        return output

    stage = '/home/uno/cloudru-stage-' + stamp
    backup = '/opt/idea-backlog-backup-cloudru-' + stamp
    root = '/opt/idea-backlog'
    ssh('mkdir -p ' + stage)
    sftp = client.open_sftp()
    manifest = json.loads((REPORT.parent / 'manifest.json').read_text(encoding='utf-8-sig'))
    for item in manifest:
        name = item['file']
        data = (ROOT / 'tool-backlog-ideas' / name).read_bytes()
        if hashlib.sha256(data).hexdigest().upper() != item['sha256']:
            raise RuntimeError('Release file changed after preparation: ' + name)
        ssh('mkdir -p ' + stage + '/' + str(pathlib.PurePosixPath(name).parent))
        with sftp.open(stage + '/' + name, 'wb') as remote:
            remote.write(data)
    ssh('cd ' + stage + ' && npm ci --omit=dev --no-audit --no-fund >/dev/null && node --check server.js && node --check integrations/cloudru.js')
    print('Code staged; dependencies and syntax checked.', flush=True)

    # Stop before snapshot; no application records are edited by deployment.
    ssh('sudo systemctl stop idea-backlog && sudo mkdir -p ' + backup + ' && sudo chmod 700 ' + backup + ' && sudo cp -a ' + root + '/. ' + backup + '/ && sudo mkdir -p ' + backup + '/deployment-systemd && if [ -d /etc/systemd/system/idea-backlog.service.d ]; then sudo cp -a /etc/systemd/system/idea-backlog.service.d ' + backup + '/deployment-systemd/; fi')
    report['backup'] = backup
    REPORT.write_text(json.dumps(report, indent=2), encoding='utf8')
    try:
        with sftp.open(root + '/data/db.json', 'rb') as remote:
            before = remote.read()
        report['databaseHashBefore'] = hashlib.sha256(before).hexdigest()
        report['records'] = len(json.loads(before)['ideas'])
        try:
            with sftp.open(root + '/.env', 'r') as remote:
                old_settings = remote.read().decode()
        except FileNotFoundError:
            old_settings = ''
        new_settings = old_settings
        for name in ['CLOUDRU_API_KEY', 'CLOUDRU_BASE_URL', 'CLOUDRU_MODEL', 'CLOUDRU_ENABLED']:
            value = env[name]
            if '\n' in value or '\r' in value:
                raise RuntimeError('Unexpected multiline setting')
            line = name + '=' + json.dumps(value)
            expression = r'(?m)^[ \t]*' + name + r'[ \t]*=[^\r\n]*'
            if re.search(expression, new_settings):
                new_settings = re.sub(expression, lambda match: line, new_settings)
            else:
                new_settings += '\n' + line + '\n'
        # The secret is transferred only in the encrypted SSH stream into a .env file.
        settings_path = stage + '/.env'
        with sftp.open(settings_path, 'wb') as remote:
            remote.write(new_settings.encode())
        sftp.chmod(settings_path, 0o600)
        for item in manifest:
            name = item['file']
            ssh('sudo mkdir -p ' + root + '/' + str(pathlib.PurePosixPath(name).parent) + ' && sudo cp ' + stage + '/' + name + ' ' + root + '/' + name)
        ssh('sudo install -o uno -g uno -m 600 ' + settings_path + ' ' + root + '/.env && sudo mkdir -p /etc/systemd/system/idea-backlog.service.d && printf "[Service]\\nEnvironment=CLOUDRU_ENV_FILE=/opt/idea-backlog/.env\\n" | sudo tee /etc/systemd/system/idea-backlog.service.d/cloudru.conf >/dev/null && sudo chown -R uno:uno ' + root + '/integrations && sudo systemctl daemon-reload && sudo systemctl start idea-backlog && sudo systemctl is-active --quiet idea-backlog')
        for _ in range(20):
            try:
                ssh('curl -fsS http://127.0.0.1/api/ideas >/dev/null')
                break
            except RuntimeError:
                time.sleep(1)
        else:
            raise RuntimeError('API did not start')
        with sftp.open(root + '/data/db.json', 'rb') as remote:
            after = remote.read()
        if before != after:
            raise RuntimeError('Database changed unexpectedly')
        report.update(serverUpdated=True, databaseUnchanged=True, cloudruEnabled=True, model=env['CLOUDRU_MODEL'])
        REPORT.write_text(json.dumps(report, indent=2), encoding='utf8')
        print('Server updated; service active; database unchanged; backup: ' + backup, flush=True)
    except Exception:
        # Restore code and configuration, not the database.
        ssh('sudo systemctl stop idea-backlog; ' + ' && '.join('sudo cp ' + backup + '/' + item['file'] + ' ' + root + '/' + item['file'] for item in manifest if item['file'] != 'integrations/cloudru.js') + '; if sudo test -f ' + backup + '/.env; then sudo cp ' + backup + '/.env ' + root + '/.env; fi; sudo systemctl start idea-backlog')
        raise
    finally:
        # Remove the second copy of the transferred credential; .env is the only secret file.
        try:
            sftp.remove(settings_path)
        except Exception:
            pass
    sftp.close()
finally:
    if client:
        client.close()
    if installed:
        # Remove exactly our public key. Other access stays untouched.
        encoded_public = base64.b64encode(public_key.encode()).decode()
        cleanup = "python3 - <<'PY'\nimport pathlib,base64\np=pathlib.Path.home()/'.ssh/authorized_keys'\nk=base64.b64decode('" + encoded_public + "').decode()\np.write_text(''.join(line for line in p.read_text().splitlines(keepends=True) if line.strip()!=k))\nPY\n"
        run(cleanup, 'close-access')
        report['temporarySSHRemoved'] = True
        REPORT.write_text(json.dumps(report, indent=2), encoding='utf8')
        print('Temporary SSH access removed.', flush=True)
