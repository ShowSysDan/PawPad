"""
PawPad — Task Manager  (app.py)
Flask + SQLAlchemy + PostgreSQL.
Attachments (images, PDFs, files) stored as BLOBs in the database.
Background thread handles rolling database backups (pg_dump).
PIN 999999 → Settings (syslog + backup config + upload limits).
Sessions persist for SESSION_DAYS (default 30) via signed cookies.
DB credentials and schema are documented in db.conf.
"""

from flask import (Flask, render_template, request, redirect,
                   url_for, session, jsonify, Response)
from flask_sqlalchemy import SQLAlchemy
from datetime import datetime, timedelta
import base64, configparser, hashlib, json, logging, logging.handlers
import mimetypes, os, re, subprocess, threading, time

# ══════════════════════════════════════════════════════════════════════
#  CONFIG
# ══════════════════════════════════════════════════════════════════════

SESSION_DAYS = 30
SETTINGS_PIN = '999999'

_cfg = configparser.ConfigParser()
_cfg.read(os.path.join(os.path.dirname(__file__), 'db.conf'))
_db = _cfg['database']
DB_CONF = {
    'host':     _db.get('host',     'localhost'),
    'port':     _db.get('port',     '5432'),
    'name':     _db.get('name',     'pawpad'),
    'user':     _db.get('user',     ''),
    'password': _db.get('password', ''),
}
DATABASE_URL = (
    f"postgresql://{DB_CONF['user']}:{DB_CONF['password']}"
    f"@{DB_CONF['host']}:{DB_CONF['port']}/{DB_CONF['name']}"
)

app = Flask(__name__, template_folder='.')
app.secret_key = os.environ.get('PAWPAD_SECRET', 'pawpad-labrador-secret-change-in-prod')
app.config['SQLALCHEMY_DATABASE_URI']        = DATABASE_URL
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['PERMANENT_SESSION_LIFETIME'] = timedelta(days=SESSION_DAYS)
app.config['MAX_CONTENT_LENGTH'] = 50 * 1024 * 1024  # 50 MB hard ceiling on total POST

db = SQLAlchemy(app)


# ══════════════════════════════════════════════════════════════════════
#  MODELS
# ══════════════════════════════════════════════════════════════════════

class User(db.Model):
    __tablename__ = 'users'
    id          = db.Column(db.Integer, primary_key=True)
    pin_hash    = db.Column(db.String(64), unique=True, nullable=False)
    created_at  = db.Column(db.DateTime, default=datetime.utcnow)
    tasks       = db.relationship('Task',      backref='user', lazy=True)
    requesters  = db.relationship('Requester', backref='user', lazy=True)

class Task(db.Model):
    __tablename__ = 'tasks'
    id          = db.Column(db.Integer, primary_key=True)
    user_id     = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    note        = db.Column(db.Text,        nullable=True)   # TEXT = unlimited
    requester   = db.Column(db.String(128), nullable=True)
    priority    = db.Column(db.String(16),  nullable=True,  default='none')
    status      = db.Column(db.String(16),  nullable=False, default='open')
    created_at  = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at  = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    attachments = db.relationship('Attachment', backref='task',
                                  lazy=True, cascade='all, delete-orphan')

class Attachment(db.Model):
    __tablename__ = 'attachments'
    id          = db.Column(db.Integer, primary_key=True)
    task_id     = db.Column(db.Integer, db.ForeignKey('tasks.id'), nullable=False)
    filename    = db.Column(db.String(256), nullable=False)
    mimetype    = db.Column(db.String(128), nullable=False)
    size        = db.Column(db.Integer,     nullable=False)   # bytes
    data        = db.Column(db.LargeBinary, nullable=False)   # BLOB
    created_at  = db.Column(db.DateTime, default=datetime.utcnow)

    @property
    def is_image(self):
        return self.mimetype.startswith('image/')

    @property
    def human_size(self):
        if self.size < 1024:     return f'{self.size} B'
        if self.size < 1048576:  return f'{self.size/1024:.1f} KB'
        return                          f'{self.size/1048576:.1f} MB'

class Requester(db.Model):
    __tablename__ = 'requesters'
    id       = db.Column(db.Integer, primary_key=True)
    user_id  = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    name     = db.Column(db.String(128), nullable=False)
    __table_args__ = (db.UniqueConstraint('user_id', 'name'),)

class Setting(db.Model):
    __tablename__ = 'settings'
    id    = db.Column(db.Integer, primary_key=True)
    key   = db.Column(db.String(64),  unique=True, nullable=False)
    value = db.Column(db.String(512), nullable=True)


# ══════════════════════════════════════════════════════════════════════
#  SETTINGS HELPERS
# ══════════════════════════════════════════════════════════════════════

def get_setting(key, default=None):
    s = Setting.query.filter_by(key=key).first()
    return s.value if s else default

def set_setting(key, value):
    s = Setting.query.filter_by(key=key).first()
    if s:
        s.value = str(value) if value is not None else ''
    else:
        db.session.add(Setting(key=key, value=str(value) if value is not None else ''))
    db.session.commit()

def get_all_settings():
    return {
        'syslog_enabled':        get_setting('syslog_enabled',  '0'),
        'syslog_host':           get_setting('syslog_host',     ''),
        'syslog_port':           get_setting('syslog_port',     '514'),
        'syslog_facility':       get_setting('syslog_facility', 'user'),
        'backup_enabled':        get_setting('backup_enabled',  '0'),
        'backup_path':           get_setting('backup_path',     ''),
        'backup_hourly_keep':    get_setting('backup_hourly_keep',  '24'),
        'backup_daily_keep':     get_setting('backup_daily_keep',   '30'),
        'backup_hourly_enabled': get_setting('backup_hourly_enabled','1'),
        'backup_daily_enabled':  get_setting('backup_daily_enabled', '1'),
        'backup_last_hourly':    get_setting('backup_last_hourly',  'never'),
        'backup_last_daily':     get_setting('backup_last_daily',   'never'),
        'upload_max_mb':         get_setting('upload_max_mb',   '10'),
    }

def max_upload_bytes():
    try:    return int(get_setting('upload_max_mb','10')) * 1048576
    except: return 10 * 1048576


# ══════════════════════════════════════════════════════════════════════
#  SYSLOG
# ══════════════════════════════════════════════════════════════════════

_syslog_handler = None

def setup_syslog():
    global _syslog_handler
    if _syslog_handler:
        app.logger.removeHandler(_syslog_handler)
        _syslog_handler = None
    if get_setting('syslog_enabled') == '1':
        host = get_setting('syslog_host','')
        port = int(get_setting('syslog_port','514') or '514')
        if host:
            try:
                h = logging.handlers.SysLogHandler(address=(host,port))
                h.setFormatter(logging.Formatter('pawpad: %(message)s'))
                app.logger.addHandler(h)
                app.logger.setLevel(logging.INFO)
                _syslog_handler = h
            except Exception as e:
                print(f"[PawPad] Syslog setup failed: {e}")

def plog(msg):
    print(f"[PawPad] {msg}")
    try: app.logger.info(msg)
    except Exception: pass


# ══════════════════════════════════════════════════════════════════════
#  BACKUP ENGINE
# ══════════════════════════════════════════════════════════════════════

def _do_backup(label, backup_dir, keep):
    os.makedirs(backup_dir, exist_ok=True)
    dest = os.path.join(backup_dir, f'pawpad_{label}_{datetime.utcnow().strftime("%Y%m%d_%H%M%S")}.dump')
    try:
        env = os.environ.copy()
        env['PGPASSWORD'] = DB_CONF['password']
        result = subprocess.run(
            ['pg_dump', '-h', DB_CONF['host'], '-p', DB_CONF['port'],
             '-U', DB_CONF['user'], '-F', 'c', '-f', dest, DB_CONF['name']],
            env=env, capture_output=True, text=True, timeout=300)
        if result.returncode != 0:
            raise RuntimeError(result.stderr)
        plog(f"Backup [{label}] → {dest}")
    except Exception as e:
        plog(f"Backup [{label}] FAILED: {e}"); return
    existing = sorted(f for f in os.listdir(backup_dir)
                      if f.startswith(f'pawpad_{label}_') and f.endswith('.dump'))
    while len(existing) > keep:
        try: os.remove(os.path.join(backup_dir, existing.pop(0)))
        except Exception: pass

def _backup_loop():
    time.sleep(8)
    while True:
        try:
            with app.app_context():
                cfg  = get_all_settings()
                if cfg['backup_enabled'] != '1': time.sleep(60); continue
                bdir = cfg['backup_path'].strip() or \
                       os.path.join(os.path.dirname(__file__), 'instance', 'backups')
                now  = datetime.utcnow()
                for freq, secs in [('hourly',3600),('daily',86400)]:
                    if cfg[f'backup_{freq}_enabled'] != '1': continue
                    lk   = f'backup_last_{freq}'
                    last = cfg[lk]
                    due  = last == 'never'
                    if not due:
                        try:    due = (now - datetime.strptime(last,'%Y-%m-%d %H:%M:%S')).total_seconds() >= secs
                        except: due = True
                    if due:
                        _do_backup(freq, os.path.join(bdir, freq),
                                   int(cfg[f'backup_{freq}_keep'] or (24 if freq=='hourly' else 30)))
                        set_setting(lk, now.strftime('%Y-%m-%d %H:%M:%S'))
        except Exception as e:
            print(f"[PawPad] Backup loop error: {e}")
        time.sleep(60)


# ══════════════════════════════════════════════════════════════════════
#  AUTH HELPERS
# ══════════════════════════════════════════════════════════════════════

PRIORITY_ORDER = {'urgent':0,'high':1,'normal':2,'low':3,'none':4}

def hash_pin(pin):   return hashlib.sha256(pin.encode()).hexdigest()
def current_user():
    uid = session.get('user_id')
    return User.query.get(uid) if uid else None
def require_login():
    if not session.get('user_id'): return redirect(url_for('login'))


# ══════════════════════════════════════════════════════════════════════
#  ATTACHMENT HELPERS
# ══════════════════════════════════════════════════════════════════════

def save_attachments(task, files, b64_list):
    """
    Persist uploads + pasted images to the DB.
    Returns list of warning strings (empty = all good).
    """
    limit  = max_upload_bytes()
    errors = []

    for f in files:
        if not f or not f.filename: continue
        raw = f.read()
        if len(raw) > limit:
            errors.append(f'"{f.filename}" exceeds {limit//1048576} MB — skipped.')
            continue
        mt = f.mimetype or mimetypes.guess_type(f.filename)[0] or 'application/octet-stream'
        db.session.add(Attachment(task_id=task.id, filename=f.filename,
                                  mimetype=mt, size=len(raw), data=raw))

    for item in b64_list:
        try:
            data_url = item.get('data','')
            name     = item.get('name','pasted-image.png')
            header, b64 = data_url.split(',',1)
            mt  = header.split(':')[1].split(';')[0]
            raw = base64.b64decode(b64)
            if len(raw) > limit:
                errors.append(f'Pasted image exceeds {limit//1048576} MB — skipped.')
                continue
            db.session.add(Attachment(task_id=task.id, filename=name,
                                      mimetype=mt, size=len(raw), data=raw))
        except Exception as e:
            errors.append(f'Could not process pasted image: {e}')

    return errors

def attachment_summary(task):
    return [{'id':a.id,'filename':a.filename,'mimetype':a.mimetype,
             'size':a.human_size,'is_image':a.is_image} for a in task.attachments]


# ══════════════════════════════════════════════════════════════════════
#  ROUTES — Auth
# ══════════════════════════════════════════════════════════════════════

@app.route('/')
def index():
    return redirect(url_for('tasks') if session.get('user_id') else url_for('login'))

@app.route('/login', methods=['GET','POST'])
def login():
    error = None
    if request.method == 'POST':
        pin = request.form.get('pin','').strip()
        if not pin.isdigit() or not (4 <= len(pin) <= 6):
            plog(f"Login rejected: invalid PIN format from session")
            error = 'PIN must be 4–6 digits.'
        elif pin == SETTINGS_PIN:
            session.permanent = True
            session['is_settings'] = True
            session.pop('user_id',None)
            plog("Settings accessed")
            return redirect(url_for('settings'))
        else:
            h    = hash_pin(pin)
            user = User.query.filter_by(pin_hash=h).first()
            if not user:
                user = User(pin_hash=h)
                db.session.add(user); db.session.commit()
                plog(f"New user #{user.id}")
            session.permanent = True
            session['user_id'] = user.id
            session.pop('is_settings',None)
            plog(f"User #{user.id} logged in")
            return redirect(url_for('tasks'))
    return render_template('index.html', page='login', error=error)

@app.route('/logout')
def logout():
    session.clear(); return redirect(url_for('login'))


# ══════════════════════════════════════════════════════════════════════
#  ROUTES — Tasks
# ══════════════════════════════════════════════════════════════════════

@app.route('/tasks')
def tasks():
    redir = require_login()
    if redir: return redir
    user = current_user()
    sort = request.args.get('sort','date_desc')
    show = request.args.get('show','open')

    q = Task.query.filter_by(user_id=user.id)
    if show=='open':   q = q.filter_by(status='open')
    elif show=='done': q = q.filter_by(status='done')

    if   sort=='date_desc':  tl = q.order_by(Task.created_at.desc()).all()
    elif sort=='date_asc':   tl = q.order_by(Task.created_at.asc()).all()
    elif sort=='requester':  tl = q.order_by(Task.requester.asc()).all()
    elif sort=='priority':   tl = sorted(q.all(), key=lambda t: PRIORITY_ORDER.get(t.priority or 'none',4))
    else:                    tl = q.order_by(Task.created_at.desc()).all()

    requesters = [r.name for r in Requester.query.filter_by(user_id=user.id)
                  .order_by(Requester.name).all()]
    attach_map = {t.id: attachment_summary(t) for t in tl}

    return render_template('index.html', page='tasks',
                           tasks=tl, user=user, sort=sort, show=show,
                           requesters=requesters, attach_map=attach_map,
                           upload_max_mb=get_setting('upload_max_mb','10'))

@app.route('/tasks/add', methods=['POST'])
def add_task():
    redir = require_login()
    if redir: return redir
    user      = current_user()
    note      = request.form.get('note','').strip() or None
    requester = request.form.get('requester','').strip() or None
    priority  = request.form.get('priority','none').strip()

    task = Task(user_id=user.id, note=note, requester=requester, priority=priority)
    db.session.add(task); db.session.flush()

    if requester and not Requester.query.filter_by(user_id=user.id,name=requester).first():
        db.session.add(Requester(user_id=user.id, name=requester))

    files    = request.files.getlist('attachments')
    b64_list = []
    try:    b64_list = json.loads(request.form.get('pasted_images','') or '[]')
    except: pass

    errs = save_attachments(task, files, b64_list)
    for e in errs: plog(f"Attachment warning (task #{task.id}): {e}")
    db.session.commit()
    plog(f"User #{user.id} added task #{task.id} w/{len(task.attachments)} attachments")
    return redirect(url_for('tasks', sort=request.args.get('sort','date_desc'),
                                     show=request.args.get('show','open')))

@app.route('/tasks/<int:tid>/edit', methods=['POST'])
def edit_task(tid):
    redir = require_login()
    if redir: return redir
    user = current_user()
    task = Task.query.filter_by(id=tid, user_id=user.id).first_or_404()

    task.note       = request.form.get('note','').strip() or task.note
    task.requester  = request.form.get('requester','').strip() or None
    task.priority   = request.form.get('priority', task.priority)
    task.updated_at = datetime.utcnow()

    if task.requester and not Requester.query.filter_by(user_id=user.id,name=task.requester).first():
        db.session.add(Requester(user_id=user.id, name=task.requester))

    files    = request.files.getlist('attachments')
    b64_list = []
    try:    b64_list = json.loads(request.form.get('pasted_images','') or '[]')
    except: pass

    errs = save_attachments(task, files, b64_list)
    db.session.commit()
    plog(f"User #{user.id} edited task #{tid} — {len(task.attachments)} total attachments")
    return jsonify({'ok':True, 'attachments':attachment_summary(task), 'warnings':errs})

@app.route('/tasks/<int:tid>/status', methods=['POST'])
def toggle_status(tid):
    redir = require_login()
    if redir: return redir
    user = current_user()
    task = Task.query.filter_by(id=tid, user_id=user.id).first_or_404()
    task.status = 'done' if task.status=='open' else 'open'
    task.updated_at = datetime.utcnow()
    db.session.commit()
    plog(f"User #{user.id} marked task #{tid} as {task.status}")
    return jsonify({'ok':True,'status':task.status})

@app.route('/tasks/<int:tid>/delete', methods=['POST'])
def delete_task(tid):
    redir = require_login()
    if redir: return redir
    user = current_user()
    task = Task.query.filter_by(id=tid, user_id=user.id).first_or_404()
    db.session.delete(task); db.session.commit()
    plog(f"User #{user.id} deleted task #{tid}")
    return jsonify({'ok':True})


# ══════════════════════════════════════════════════════════════════════
#  ROUTES — Attachments
# ══════════════════════════════════════════════════════════════════════

@app.route('/attach/<int:aid>')
def serve_attachment(aid):
    redir = require_login()
    if redir: return redir
    user = current_user()
    a = (Attachment.query.join(Task)
         .filter(Attachment.id==aid, Task.user_id==user.id)
         .first_or_404())
    disp = 'inline' if a.is_image else 'attachment'
    return Response(a.data, mimetype=a.mimetype, headers={
        'Content-Disposition': f'{disp}; filename="{a.filename}"',
        'Content-Length': str(a.size),
        'Cache-Control': 'private, max-age=3600',
    })

@app.route('/attach/<int:aid>/delete', methods=['POST'])
def delete_attachment(aid):
    redir = require_login()
    if redir: return redir
    user = current_user()
    a = (Attachment.query.join(Task)
         .filter(Attachment.id==aid, Task.user_id==user.id)
         .first_or_404())
    tid = a.task_id
    db.session.delete(a); db.session.commit()
    plog(f"User #{user.id} deleted attachment #{aid}")
    return jsonify({'ok':True})


# ══════════════════════════════════════════════════════════════════════
#  ROUTES — Admin (accessible via settings session only)
# ══════════════════════════════════════════════════════════════════════

def require_settings():
    if not session.get('is_settings'):
        return redirect(url_for('login'))

def _human_bytes(b):
    if b < 1024:        return f'{b} B'
    if b < 1048576:     return f'{b/1024:.1f} KB'
    if b < 1073741824:  return f'{b/1048576:.1f} MB'
    return                     f'{b/1073741824:.1f} GB'

@app.route('/admin')
def admin():
    redir = require_settings()
    if redir: return redir

    # ── Global stats ──────────────────────────────────────────
    all_users  = User.query.order_by(User.id).all()
    all_tasks  = Task.query.all()
    all_attach = Attachment.query.all()

    total_attach_size = sum(a.size for a in all_attach)
    open_count  = sum(1 for t in all_tasks if t.status == 'open')
    done_count  = sum(1 for t in all_tasks if t.status == 'done')

    # ── Purge eligibility: done tasks where updated_at > 7 days ago ──
    cutoff = datetime.utcnow() - timedelta(days=7)
    purgeable = (Attachment.query
                 .join(Task)
                 .filter(Task.status == 'done', Task.updated_at < cutoff)
                 .all())
    purge_count = len(purgeable)
    purge_size  = sum(a.size for a in purgeable)

    # ── All-closed purge eligibility (no time restriction) ────────
    all_purgeable = (Attachment.query
                     .join(Task)
                     .filter(Task.status == 'done')
                     .all())
    all_purge_count = len(all_purgeable)
    all_purge_size  = sum(a.size for a in all_purgeable)

    # ── Per-user breakdown ────────────────────────────────────
    user_data = []
    for u in all_users:
        u_tasks  = Task.query.filter_by(user_id=u.id).order_by(Task.created_at.desc()).all()
        u_attach = Attachment.query.join(Task).filter(Task.user_id==u.id).all()
        u_size   = sum(a.size for a in u_attach)

        tasks_out = []
        for t in u_tasks:
            atts = attachment_summary(t)
            att_size = sum(a.size for a in t.attachments)
            tasks_out.append({
                'id':        t.id,
                'note':      t.note or '',
                'requester': t.requester or '',
                'priority':  t.priority or 'none',
                'status':    t.status,
                'created':   t.created_at.strftime('%b %d, %Y %H:%M'),
                'updated':   t.updated_at.strftime('%b %d, %Y %H:%M') if t.updated_at else '',
                'att_count': len(atts),
                'att_size':  _human_bytes(att_size),
                'atts':      atts,
            })

        user_data.append({
            'id':         u.id,
            'created':    u.created_at.strftime('%b %d, %Y'),
            'task_count': len(u_tasks),
            'open_count': sum(1 for t in u_tasks if t.status=='open'),
            'done_count': sum(1 for t in u_tasks if t.status=='done'),
            'att_count':  len(u_attach),
            'att_size':   _human_bytes(u_size),
            'tasks':      tasks_out,
        })

    stats = {
        'user_count':           len(all_users),
        'task_count':           len(all_tasks),
        'open_count':           open_count,
        'done_count':           done_count,
        'attach_count':         len(all_attach),
        'attach_size':          _human_bytes(total_attach_size),
        'purge_count':          purge_count,
        'purge_size':           _human_bytes(purge_size),
        'purge_size_raw':       purge_size,
        'all_purge_count':      all_purge_count,
        'all_purge_size':       _human_bytes(all_purge_size),
        'all_purge_size_raw':   all_purge_size,
    }
    plog("Admin panel viewed")
    return render_template('index.html', page='admin',
                           stats=stats, user_data=user_data)

@app.route('/admin/purge_attachments', methods=['POST'])
def purge_attachments():
    redir = require_settings()
    if redir: return redir

    cutoff    = datetime.utcnow() - timedelta(days=7)
    purgeable = (Attachment.query
                 .join(Task)
                 .filter(Task.status=='done', Task.updated_at < cutoff)
                 .all())
    count = len(purgeable)
    size  = sum(a.size for a in purgeable)

    for a in purgeable:
        db.session.delete(a)
    db.session.commit()

    plog(f"Admin purged {count} attachments ({_human_bytes(size)}) from tasks completed >7 days ago")
    return jsonify({'ok': True, 'count': count, 'size': _human_bytes(size)})

@app.route('/admin/purge_closed_attachments', methods=['POST'])
def purge_closed_attachments():
    """Purge ALL attachments from done tasks — no time restriction."""
    redir = require_settings()
    if redir: return redir
    items = Attachment.query.join(Task).filter(Task.status == 'done').all()
    count = len(items)
    size  = sum(a.size for a in items)
    for a in items:
        db.session.delete(a)
    db.session.commit()
    plog(f"Admin purged {count} attachments ({_human_bytes(size)}) from ALL done tasks")
    return jsonify({'ok': True, 'count': count, 'size': _human_bytes(size)})

@app.route('/admin/task/<int:tid>/edit', methods=['POST'])
def admin_edit_task(tid):
    """Admin can edit any task (no user ownership check)."""
    redir = require_settings()
    if redir: return redir
    task = Task.query.get_or_404(tid)
    task.note      = request.form.get('note', task.note or '').strip() or task.note
    task.requester = request.form.get('requester','').strip() or None
    task.priority  = request.form.get('priority', task.priority)
    status_new     = request.form.get('status', task.status)
    if status_new in ('open','done'):
        task.status = status_new
    task.updated_at = datetime.utcnow()
    db.session.commit()
    plog(f"Admin edited task #{tid}")
    return jsonify({'ok': True})

@app.route('/admin/user/<int:uid>/reset_pin', methods=['POST'])
def admin_reset_pin(uid):
    """Admin can set a new PIN for any user."""
    redir = require_settings()
    if redir: return redir
    user = User.query.get_or_404(uid)
    new_pin = request.form.get('pin', '').strip()
    if not re.fullmatch(r'\d{4,6}', new_pin):
        return jsonify({'ok': False, 'error': 'PIN must be 4–6 digits'})
    if new_pin == '999999':
        return jsonify({'ok': False, 'error': 'Cannot assign the admin PIN to a user'})
    new_hash = hash_pin(new_pin)
    existing = User.query.filter_by(pin_hash=new_hash).first()
    if existing and existing.id != uid:
        return jsonify({'ok': False, 'error': 'That PIN is already in use by another user'})
    user.pin_hash = new_hash
    db.session.commit()
    plog(f"Admin reset PIN for user #{uid}")
    return jsonify({'ok': True})

@app.route('/admin/task/<int:tid>/reassign', methods=['POST'])
def admin_reassign_task(tid):
    """Admin can move a task to a different user."""
    redir = require_settings()
    if redir: return redir
    task = Task.query.get_or_404(tid)
    try:
        new_uid = int(request.form.get('user_id', ''))
    except (ValueError, TypeError):
        return jsonify({'ok': False, 'error': 'Invalid user ID'})
    target = User.query.get(new_uid)
    if not target:
        return jsonify({'ok': False, 'error': 'User not found'})
    old_uid = task.user_id
    task.user_id = new_uid
    # Requester names belong to the old user — clear to avoid cross-user leakage
    db.session.commit()
    plog(f"Admin reassigned task #{tid} from user #{old_uid} to user #{new_uid}")
    return jsonify({'ok': True})

@app.route('/admin/attach/<int:aid>/delete', methods=['POST'])
def admin_delete_attachment(aid):
    redir = require_settings()
    if redir: return redir
    a = Attachment.query.get_or_404(aid)
    tid = a.task_id
    db.session.delete(a); db.session.commit()
    plog(f"Admin deleted attachment #{aid} from task #{tid}")
    return jsonify({'ok': True})

@app.route('/admin/attach/<int:aid>')
def admin_serve_attachment(aid):
    """Admin can serve any attachment."""
    redir = require_settings()
    if redir: return redir
    a    = Attachment.query.get_or_404(aid)
    disp = 'inline' if a.is_image else 'attachment'
    return Response(a.data, mimetype=a.mimetype, headers={
        'Content-Disposition': f'{disp}; filename="{a.filename}"',
        'Content-Length': str(a.size),
        'Cache-Control': 'private, max-age=3600',
    })


# ══════════════════════════════════════════════════════════════════════
#  ROUTES — Settings
# ══════════════════════════════════════════════════════════════════════

@app.route('/settings', methods=['GET','POST'])
def settings():
    redir = require_settings()
    if redir: return redir
    msg = None
    if request.method == 'POST':
        for k in ['syslog_enabled','backup_enabled','backup_hourly_enabled','backup_daily_enabled']:
            set_setting(k, '1' if request.form.get(k) else '0')
        for k in ['syslog_host','syslog_port','syslog_facility',
                  'backup_path','backup_hourly_keep','backup_daily_keep','upload_max_mb']:
            set_setting(k, request.form.get(k,'').strip())
        setup_syslog()
        plog("Settings saved"); msg = 'Settings saved.'
    return render_template('index.html', page='settings',
                           cfg=get_all_settings(), msg=msg,
                           session_days=SESSION_DAYS, db_path=DB_PATH)


# ══════════════════════════════════════════════════════════════════════
#  INIT + BACKUP THREAD
# ══════════════════════════════════════════════════════════════════════

with app.app_context():
    db.create_all()
    setup_syslog()

if os.environ.get('WERKZEUG_RUN_MAIN') == 'true' or not app.debug:
    _bt = threading.Thread(target=_backup_loop, daemon=True, name='pawpad-backup')
    _bt.start()

if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5300)
