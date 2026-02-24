# PawPad

A self-hosted, PIN-based task manager with file attachments, dark theme, rolling database backups, and an admin panel. Built with Flask + SQLite — single binary-style deployment, no external services required.

---

## Features

- **PIN authentication** — any 4–6 digit PIN creates an account on first use; no usernames or email
- **Task management** — create, edit, prioritize (urgent / high / normal / low), and close tasks
- **File attachments** — drag-and-drop, click-to-browse, or paste images directly; stored as BLOBs in SQLite so backups include everything
- **Dark theme** — comfortable low-light UI out of the box
- **Admin panel** — system-wide task and attachment management, per-user breakdown, purge tools
- **Rolling backups** — hourly and daily SQLite backups with configurable retention (safe while running)
- **Syslog forwarding** — optional remote syslog for operational monitoring
- **Systemd service** — one-command installer sets up and starts PawPad as a system service

---

## Requirements

- Python 3.8 or later
- `python3-venv` (for virtual environment support)
- Linux with systemd (for the installer; manual run works on any OS)

---

## Quick Install (systemd service)

Clone the repo to wherever you want PawPad to live, then run the installer from that directory:

```bash
git clone <repo-url> ~/pawpad      # or any path you prefer
cd ~/pawpad
sudo bash install.sh
```

The installer will:
1. Create a Python virtualenv at `venv/` inside the project directory
2. Install dependencies into the virtualenv
3. Generate a random secret key
4. Write `/etc/systemd/system/pawpad.service`
5. Enable and start the service

PawPad will be available at **http://localhost:5000**.

> **Note:** If `python3-venv` is not installed, the installer will tell you.
> Install it with: `apt install python3-venv` (Debian/Ubuntu)

---

## Manual Install

```bash
# 1. Clone or download the project
git clone <repo-url> pawpad
cd pawpad

# 2. Create and activate a virtualenv
python3 -m venv venv
source venv/bin/activate

# 3. Install dependencies
pip install -r requirements.txt

# 4. (Optional) Set a secret key
export PAWPAD_SECRET="replace-with-a-long-random-string"

# 5. Run
python3 app.py
```

Open **http://localhost:5000** in your browser.

To stop, press `Ctrl+C`. To reactivate the virtualenv in a new shell:
```bash
source venv/bin/activate
```

---

## Accessing PawPad

### Regular users

Enter any 4–6 digit PIN. If the PIN has never been used before, a new account is created automatically. Write down your PIN — it cannot be recovered.

| PIN | Result |
|-----|--------|
| Any 4–6 digit number (not `999999`) | Opens your personal task list |
| `999999` | Opens Settings + Admin panel |

### Admin / Settings (PIN 999999)

The settings PIN opens a separate session that can:

- Configure syslog, backups, and attachment size limits
- View all tasks from all users
- Manage and delete attachments across all users
- Purge attachments from closed tasks

---

## Admin Panel

Access via PIN `999999` → **Admin Panel** link.

### Overview tab
- Global stats (users, tasks, file count and size)
- **Purge Old Attachments** — delete attachments from tasks closed more than 7 days ago (preserves recently-closed tasks)

### All Tasks tab
- Flat list of every task across all user accounts
- Filter by status: All / Open / Done
- Edit or toggle status for any task

### Attachments tab
- Browse all attachments system-wide with image previews
- Delete individual attachments
- **Purge ALL Closed Task Attachments** — immediately removes all attachments from every done task (no time restriction)
- **Purge Closed >7 days** — same as Overview tab purge

---

## Configuration

### Environment variable

| Variable | Default | Description |
|----------|---------|-------------|
| `PAWPAD_SECRET` | `pawpad-labrador-secret-change-in-prod` | Flask session signing key — **change this in production** |

### In `app.py` (top of file)

| Constant | Default | Description |
|----------|---------|-------------|
| `SESSION_DAYS` | `30` | How long a login session persists |
| `SETTINGS_PIN` | `999999` | PIN to access Settings / Admin |

### Via the Settings page (PIN 999999)

| Setting | Description |
|---------|-------------|
| Syslog | Enable remote syslog forwarding (host, port, facility) |
| Backup enabled | Turn scheduled backups on or off |
| Backup directory | Where backup files are stored (default: `instance/backups/`) |
| Hourly backups | Enable and set retention count (default: keep 24) |
| Daily backups | Enable and set retention count (default: keep 30) |
| Max file size | Per-file upload limit in MB (default: 10, max: 100) |

---

## Backups

PawPad runs a background thread that copies the live SQLite database using SQLite's built-in `backup()` API — safe to run while the app is active and includes all attachment BLOBs.

Backups are stored in subdirectories:
```
instance/backups/
├── hourly/   pawpad_hourly_20250120_140000.db  (keep last 24)
└── daily/    pawpad_daily_20250120_000000.db   (keep last 30)
```

To restore, stop the service and replace `instance/pawpad.db` with a backup file.

---

## Service Management

```bash
systemctl status pawpad      # Check status
systemctl restart pawpad     # Restart
systemctl stop pawpad        # Stop
journalctl -u pawpad -f      # Follow logs
```

The service file lives at `/etc/systemd/system/pawpad.service` and contains the generated `PAWPAD_SECRET`. Back it up if you need sessions to survive a reinstall.

---

## Security Notes

- **Change `PAWPAD_SECRET`** before exposing PawPad to a network. The default value is public.
- **PIN 999999** gives full admin access to all data. Use a firewall or reverse proxy with authentication if the instance is publicly accessible.
- PawPad has no HTTPS support built in. Place it behind a reverse proxy (nginx, Caddy) for TLS in production.
- Attachment files are stored in the database, not on the filesystem. There is no separate upload directory to secure.

---

## License

MIT
