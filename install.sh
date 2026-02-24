#!/usr/bin/env bash
# ══════════════════════════════════════════════════════
#  PawPad Installer
#  Creates a virtualenv, installs deps, and starts a
#  systemd service for PawPad.
#  Run as root from wherever PawPad lives:
#    sudo bash install.sh
# ══════════════════════════════════════════════════════

set -e

SERVICE_NAME="pawpad"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

# ── Colour helpers ─────────────────────────────────────
GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
info()  { echo -e "${GREEN}[PawPad]${NC} $*"; }
warn()  { echo -e "${YELLOW}[PawPad]${NC} $*"; }
error() { echo -e "${RED}[PawPad] ERROR:${NC} $*" >&2; exit 1; }

# ── Must run as root ───────────────────────────────────
if [[ "$EUID" -ne 0 ]]; then
    error "This installer must be run as root.  Try: sudo bash install.sh"
fi

# ── Resolve install directory ──────────────────────────
INSTALL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
info "Install directory: $INSTALL_DIR"

# ── Detect the non-root user who owns the directory ───
APP_USER="${SUDO_USER:-}"
if [[ -z "$APP_USER" ]]; then
    APP_USER="$(stat -c '%U' "$INSTALL_DIR")"
fi
if [[ "$APP_USER" == "root" ]]; then
    warn "Running as root with no SUDO_USER — service will run as root."
    warn "Consider running: sudo -u <your-user> bash install.sh"
fi
info "Service will run as user: $APP_USER"

# ── Detect Python 3 ───────────────────────────────────
PYTHON3="$(command -v python3 || true)"
[[ -z "$PYTHON3" ]] && error "python3 not found. Install it first: apt install python3"
info "Python: $PYTHON3 ($($PYTHON3 --version 2>&1))"

# ── Ensure python3-venv is available ──────────────────
if ! $PYTHON3 -m venv --help &>/dev/null; then
    error "python3-venv not found. Install it first: apt install python3-venv"
fi

# ── Create virtualenv ─────────────────────────────────
VENV_DIR="$INSTALL_DIR/venv"
if [[ -d "$VENV_DIR" ]]; then
    info "Virtualenv already exists: $VENV_DIR"
else
    info "Creating virtualenv: $VENV_DIR"
    $PYTHON3 -m venv "$VENV_DIR"
fi
VENV_PYTHON="$VENV_DIR/bin/python3"
VENV_PIP="$VENV_DIR/bin/pip"

# ── Install Python dependencies into venv ─────────────
info "Installing Python dependencies into venv..."
"$VENV_PIP" install --upgrade pip --quiet
"$VENV_PIP" install -r "$INSTALL_DIR/requirements.txt" --quiet
info "Dependencies installed."

# ── Fix venv ownership so the service user can read it ─
APP_GROUP="$(id -gn "$APP_USER" 2>/dev/null || echo "$APP_USER")"
chown -R "$APP_USER":"$APP_GROUP" "$VENV_DIR" 2>/dev/null || true

# ── Create instance directory ─────────────────────────
mkdir -p "$INSTALL_DIR/instance"
chown "$APP_USER":"$APP_GROUP" "$INSTALL_DIR/instance" 2>/dev/null || true
info "Instance directory ready: $INSTALL_DIR/instance"

# ── Generate a secret key ─────────────────────────────
SECRET=$("$VENV_PYTHON" -c "import secrets; print(secrets.token_hex(32))")
info "Generated PAWPAD_SECRET."

# ── Write systemd service file ────────────────────────
info "Writing service file: $SERVICE_FILE"
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=PawPad Task Manager
After=network.target

[Service]
Type=simple
User=${APP_USER}
WorkingDirectory=${INSTALL_DIR}
Environment=PAWPAD_SECRET=${SECRET}
ExecStart=${VENV_PYTHON} ${INSTALL_DIR}/app.py
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

# ── Enable and start the service ─────────────────────
info "Reloading systemd daemon..."
systemctl daemon-reload

info "Enabling ${SERVICE_NAME} service..."
systemctl enable "$SERVICE_NAME"

info "Starting ${SERVICE_NAME} service..."
systemctl start "$SERVICE_NAME"

# ── Done ──────────────────────────────────────────────
echo ""
echo -e "${GREEN}══════════════════════════════════════════════════${NC}"
echo -e "${GREEN}  PawPad is installed and running!${NC}"
echo -e "${GREEN}══════════════════════════════════════════════════${NC}"
echo ""
echo -e "  Access:   ${YELLOW}http://localhost:5000${NC}"
echo -e "  Service:  systemctl status ${SERVICE_NAME}"
echo -e "  Logs:     journalctl -u ${SERVICE_NAME} -f"
echo -e "  Stop:     systemctl stop ${SERVICE_NAME}"
echo -e "  Restart:  systemctl restart ${SERVICE_NAME}"
echo ""
echo -e "  ${YELLOW}Note:${NC} PAWPAD_SECRET is stored in ${SERVICE_FILE}"
echo -e "        Back it up if you want sessions to survive reinstalls."
echo ""
