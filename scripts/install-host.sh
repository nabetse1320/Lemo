#!/bin/sh
# Instala Lemo Host en este equipo Linux. Es idempotente: se puede ejecutar otra vez para actualizar.
# Uso: install-host.sh <lemo-host.js> [binario-node]
set -eu

die() {
  echo "Error: $*" >&2
  exit 1
}

usage() {
  echo "Uso: $0 <lemo-host.js> [binario-node]"
  echo "  lemo-host.js   bundle generado por el build (dist/host/lemo-host.js)."
  echo "  binario-node   opcional. Si no se indica: node del PATH, o ~/.lemo-host/node/bin/node."
  echo "                 Hace falta Node 20 o superior."
}

if [ $# -lt 1 ]; then
  usage
  exit 2
fi
case "$1" in
  -h|--help) usage; exit 0 ;;
esac

BUNDLE=$1
[ -f "$BUNDLE" ] || die "no encuentro el archivo «$BUNDLE»."
BUNDLE_DIR=$(cd "$(dirname "$BUNDLE")" && pwd)
BUNDLE_ABS="$BUNDLE_DIR/$(basename "$BUNDLE")"

USER_NAME=$(id -un)
GROUP_NAME=$(id -gn 2>/dev/null || echo "$USER_NAME")
APP_HOME="$HOME/.lemo-host"
APP_DIR="$APP_HOME/app"
BIN_DIR="$HOME/.local/bin"

# ---------- Node ----------
if [ $# -ge 2 ]; then
  NODE_CANDIDATE=$2
elif command -v node >/dev/null 2>&1; then
  NODE_CANDIDATE=node
else
  NODE_CANDIDATE="$APP_HOME/node/bin/node"
fi
NODE_BIN=$(command -v "$NODE_CANDIDATE" 2>/dev/null || true)
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  die "no encuentro Node («$NODE_CANDIDATE»). Instala Node 20 o superior, o pasa su ruta como segundo argumento."
fi
NODE_MAJOR=$("$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if ! [ "$NODE_MAJOR" -ge 20 ] 2>/dev/null; then
  die "Node $NODE_MAJOR no sirve: Lemo Host necesita Node 20 o superior («$NODE_BIN»)."
fi
echo "Usando Node $NODE_MAJOR en $NODE_BIN"

# ---------- Aplicación ----------
mkdir -p "$APP_DIR"
chmod 700 "$APP_HOME"
cp "$BUNDLE_ABS" "$APP_DIR/lemo-host.js.tmp"
mv "$APP_DIR/lemo-host.js.tmp" "$APP_DIR/lemo-host.js"
echo "Aplicación instalada en $APP_DIR/lemo-host.js"

# Comando «lemo-host» para el usuario.
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/lemo-host.tmp" <<EOF
#!/bin/sh
exec "$NODE_BIN" "$APP_DIR/lemo-host.js" "\$@"
EOF
chmod 755 "$BIN_DIR/lemo-host.tmp"
mv "$BIN_DIR/lemo-host.tmp" "$BIN_DIR/lemo-host"
echo "Comando creado: $BIN_DIR/lemo-host"

# ---------- Servicio ----------
MODE=manual
if [ -d /etc/sv ] && [ -d /etc/service ] && command -v chpst >/dev/null 2>&1 \
   && command -v svlogd >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
  MODE=runit
elif command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  MODE=systemd
fi

install_runit() {
  CHPST=$(command -v chpst)
  SVC=/etc/sv/lemo-host
  TMP_RUN="$APP_HOME/run.tmp"
  TMP_LOG="$APP_HOME/log-run.tmp"

  cat > "$TMP_RUN" <<EOF
#!/bin/sh
set -eu
umask 077
export HOME=$HOME USER=$USER_NAME LOGNAME=$USER_NAME
cd $HOME
exec $CHPST -u $USER_NAME:$GROUP_NAME $NODE_BIN $APP_DIR/lemo-host.js serve 2>&1
EOF
  cat > "$TMP_LOG" <<EOF
#!/bin/sh
exec $CHPST -u $USER_NAME:$GROUP_NAME $(command -v svlogd) -tt /var/log/lemo-host
EOF

  sudo mkdir -p "$SVC/log" /var/log/lemo-host
  sudo chown "$USER_NAME:$GROUP_NAME" /var/log/lemo-host
  sudo tee "$SVC/run" < "$TMP_RUN" > /dev/null
  sudo tee "$SVC/log/run" < "$TMP_LOG" > /dev/null
  sudo chmod 755 "$SVC/run" "$SVC/log/run"
  rm -f "$TMP_RUN" "$TMP_LOG"

  if [ -L /etc/service/lemo-host ]; then
    sudo sv restart lemo-host >/dev/null 2>&1 || true
    echo "Servicio reiniciado con la nueva versión."
  else
    sudo ln -s "$SVC" /etc/service/lemo-host
    sleep 3
    sudo sv up lemo-host >/dev/null 2>&1 || true
    echo "Servicio creado y arrancado."
  fi
}

install_systemd() {
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/lemo-host.service.tmp" <<EOF
[Unit]
Description=Lemo Host (guarda las conversaciones y recuerdos de Lemo)
After=network-online.target

[Service]
ExecStart=$NODE_BIN $APP_DIR/lemo-host.js serve
Environment=HOME=$HOME
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
  mv "$UNIT_DIR/lemo-host.service.tmp" "$UNIT_DIR/lemo-host.service"
  systemctl --user daemon-reload
  systemctl --user enable lemo-host >/dev/null
  systemctl --user restart lemo-host
  echo "Servicio de usuario (systemd) instalado y arrancado."
  echo "Para que siga activo sin sesión abierta, un administrador debe ejecutar:"
  echo "  sudo loginctl enable-linger $USER_NAME"
}

case "$MODE" in
  runit)
    echo "Detectado runit: se crea el servicio en /etc/sv/lemo-host."
    install_runit
    ;;
  systemd)
    echo "Detectado systemd de usuario: se crea la unidad lemo-host."
    install_systemd
    ;;
  *)
    echo "No se detectó runit ni systemd de usuario: no se crea servicio."
    echo "Arráncalo a mano cuando lo necesites (o déjalo en segundo plano con nohup):"
    echo "  \"$NODE_BIN\" \"$APP_DIR/lemo-host.js\" serve"
    ;;
esac

# ---------- Resumen ----------
echo ""
echo "Lemo Host instalado."
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Aviso: $BIN_DIR no está en tu PATH; usa la ruta completa o añádela." ;;
esac
echo "Para emparejar Lemo con este equipo:   lemo-host pair"
case "$MODE" in
  runit)
    echo "Estado del servicio:                   sudo sv status lemo-host"
    echo "Registro (logs):                       /var/log/lemo-host/current"
    ;;
  systemd)
    echo "Estado del servicio:                   systemctl --user status lemo-host"
    echo "Registro (logs):                       journalctl --user -u lemo-host"
    ;;
  *)
    echo "Registro: la salida del proceso que arranques a mano."
    ;;
esac
