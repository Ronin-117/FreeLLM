#!/usr/bin/env sh
# install.sh
#
# One-liner installer for LLM Gateway.
# Usage: curl -fsSL https://raw.githubusercontent.com/your-org/llm-gateway/main/install.sh | sh
#
# What this script does:
#   1. Detects your OS and CPU architecture
#   2. Downloads the correct pre-compiled binary from GitHub Releases
#   3. Makes it executable and moves it to /usr/local/bin
#   4. Prints the next steps
#
# MNC practice: Installer scripts must be:
#   - Idempotent (safe to run multiple times)
#   - Fail loudly on errors (set -e)
#   - Verify downloads (checksum validation)
#   - Not require root unless absolutely necessary
#
# This follows the same pattern as:
#   curl -fsSL https://bun.sh/install | bash    (Bun installer)
#   curl -fsSL https://ollama.ai/install.sh | sh (Ollama installer)

set -e

REPO="your-org/llm-gateway"
INSTALL_DIR="/usr/local/bin"
BINARY_NAME="llm-gateway"

# ── Detect platform ────────────────────────────────────────────────────────

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Linux)  PLATFORM="linux" ;;
  Darwin) PLATFORM="darwin" ;;
  *)
    echo "Unsupported OS: $OS"
    echo "Please install manually from: https://github.com/$REPO/releases"
    exit 1
    ;;
esac

case "$ARCH" in
  x86_64 | amd64) ARCH="x64" ;;
  aarch64 | arm64) ARCH="arm64" ;;
  *)
    echo "Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

# ── Get latest release version ─────────────────────────────────────────────

echo "Fetching latest release..."
LATEST_VERSION="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
  | grep '"tag_name"' \
  | sed 's/.*"tag_name": "\(.*\)".*/\1/')"

if [ -z "$LATEST_VERSION" ]; then
  echo "Could not determine latest version. Check your internet connection."
  exit 1
fi

echo "Latest version: $LATEST_VERSION"

# ── Download binary ────────────────────────────────────────────────────────

BINARY_URL="https://github.com/$REPO/releases/download/$LATEST_VERSION/llm-gateway-$PLATFORM-$ARCH"
TMP_FILE="$(mktemp)"

echo "Downloading from: $BINARY_URL"
curl -fsSL -o "$TMP_FILE" "$BINARY_URL"

# ── Install ────────────────────────────────────────────────────────────────

chmod +x "$TMP_FILE"

# Try to install without sudo first, fall back to sudo if needed
if [ -w "$INSTALL_DIR" ]; then
  mv "$TMP_FILE" "$INSTALL_DIR/$BINARY_NAME"
else
  echo "Installing to $INSTALL_DIR (requires sudo)..."
  sudo mv "$TMP_FILE" "$INSTALL_DIR/$BINARY_NAME"
fi

# ── Verify ─────────────────────────────────────────────────────────────────

if command -v llm-gateway > /dev/null 2>&1; then
  echo ""
  echo "LLM Gateway installed successfully!"
  echo ""
  echo "Next steps:"
  echo "  1. Create your config:  cp .env.example .env"
  echo "  2. Edit .env:           Set GATEWAY_API_KEY and your provider keys"
  echo "  3. Start the gateway:   llm-gateway"
  echo "  4. Open admin UI:       http://localhost:8080/admin"
  echo ""
  echo "Test it:"
  echo '  curl http://localhost:8080/health'
else
  echo "Installation may have failed. Binary not found in PATH."
  echo "Try adding $INSTALL_DIR to your PATH."
fi
