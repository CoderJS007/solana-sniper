"""
Deploy script — uploads source files to VPS, compiles TypeScript, and restarts the bot.
Usage:  python deploy.py
        python deploy.py --env-only    (push .env changes only, then restart)
"""
import paramiko, os, sys, time

VPS_HOST    = '2.25.154.90'
VPS_USER    = 'root'
KEY_FILE    = os.path.join(os.environ.get('USERPROFILE', os.path.expanduser('~')), '.ssh', 'sniper_vps')
LOCAL_BASE  = os.path.dirname(os.path.abspath(__file__))
REMOTE_BASE = '/root/sniper'

ENV_ONLY = '--env-only' in sys.argv

def connect():
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(VPS_HOST, username=VPS_USER, key_filename=KEY_FILE, timeout=15)
    return client

def run(client, cmd, timeout=120):
    _, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode('utf-8', errors='replace').strip()
    err = stderr.read().decode('utf-8', errors='replace').strip()
    rc  = stdout.channel.recv_exit_status()
    return rc, out, err

def upload(sftp, local_path, remote_path):
    sftp.put(local_path, remote_path)
    print(f'  uploaded: {os.path.basename(local_path)}')

print(f'Connecting to {VPS_HOST}...')
client = connect()
sftp   = client.open_sftp()

if ENV_ONLY:
    print('Pushing .env only...')
    upload(sftp, os.path.join(LOCAL_BASE, '.env'), f'{REMOTE_BASE}/.env')
    sftp.close()
else:
    print('Uploading source files...')
    for fname in ['package.json', 'tsconfig.json', '.env']:
        local = os.path.join(LOCAL_BASE, fname)
        if os.path.exists(local):
            upload(sftp, local, f'{REMOTE_BASE}/{fname}')

    src_dir = os.path.join(LOCAL_BASE, 'src')
    for fname in sorted(os.listdir(src_dir)):
        if fname.endswith('.ts'):
            upload(sftp, os.path.join(src_dir, fname), f'{REMOTE_BASE}/src/{fname}')

    sftp.close()

    # Compile TypeScript → JavaScript on VPS (eliminates ts-node startup overhead)
    print('Compiling TypeScript...')
    rc, out, err = run(client, f'cd {REMOTE_BASE} && npm run build 2>&1', timeout=120)
    if rc != 0:
        print(f'Build failed: {err}\n{out}')
        sys.exit(1)
    print('Build OK.')

# Start / restart with compiled JS (node dist/index.js — no ts-node overhead)
print('Restarting bot...')
run(client, f'pm2 delete sniper 2>/dev/null || true')
rc, out, err = run(client, f'cd {REMOTE_BASE} && pm2 start dist/index.js --name sniper', timeout=30)
if rc != 0:
    print(f'Start failed: {err}'); sys.exit(1)
run(client, 'pm2 save')

time.sleep(4)
_, log_out, _ = run(client, 'pm2 logs sniper --lines 6 --nostream 2>&1')
if log_out:
    print('\nRecent logs:')
    print(log_out)

client.close()
print('\nDone.')
