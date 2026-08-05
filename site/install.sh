#!/usr/bin/env sh
# Instala o binario mais recente do sinapse a partir dos GitHub Releases.
# Uso: curl -fsSL https://sinapse-1xx.pages.dev/install.sh | sh
set -eu

REPO="vinimostaco/sinapse"
INSTALL_DIR="${SINAPSE_INSTALL_DIR:-$HOME/.local/bin}"

os="$(uname -s)"
arch="$(uname -m)"

case "$os" in
  Linux)
    if [ "$arch" != "x86_64" ]; then
      echo "arquitetura nao suportada: $arch (Linux so tem build x86_64 por enquanto)" >&2
      exit 1
    fi
    platform="linux-x64"
    ;;
  Darwin)
    case "$arch" in
      arm64) platform="darwin-arm64" ;;
      x86_64) platform="darwin-x64" ;;
      *)
        echo "arquitetura nao suportada: $arch" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "SO nao suportado por este instalador: $os." >&2
    echo "Baixe manualmente em https://github.com/$REPO/releases" >&2
    exit 1
    ;;
esac

url="https://github.com/$REPO/releases/latest/download/sinapse-$platform"

echo "Baixando sinapse ($platform)..."
mkdir -p "$INSTALL_DIR"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

curl -fsSL "$url" -o "$tmp"
chmod +x "$tmp"
mv "$tmp" "$INSTALL_DIR/sinapse"

echo "sinapse instalado em $INSTALL_DIR/sinapse"

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo "Adicione ao seu PATH:"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac
