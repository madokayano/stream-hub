#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Публикация Stream Hub на GitHub.
#
# Использование:
#   ./publish.sh                      # логин/репозиторий по умолчанию: madokayano/stream-hub
#   ./publish.sh ЛОГИН [репозиторий]  # если форк или другое имя
#
# Что делает:
#   1. проверяет/исправляет бейджи в README под нужный логин
#   2. коммитит изменения (если есть)
#   3. пушит в https://github.com/ЛОГИН/РЕПОЗИТОРИЙ (ветка main)
#   4. создаёт тег v1.0.0 → GitHub Actions соберёт установщик и портативную версию
#
# Требуется: git + заранее созданный пустой репозиторий на GitHub.
# Пароль при пуше по HTTPS — это Personal Access Token (Contents: Read and write).
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

LOGIN="${1:-madokayano}"
REPO="${2:-stream-hub}"
TAG="v1.0.0"

cd "$(dirname "$0")"

echo "→ 1/4 бейджи README (логин: $LOGIN, репозиторий: $REPO)"
python3 - "$LOGIN" "$REPO" <<'PY'
import re, sys, pathlib
login, repo = sys.argv[1], sys.argv[2]
p = pathlib.Path("README.md")
text = p.read_text(encoding="utf-8")
new = text.replace("USERNAME", login)
new = re.sub(r"github\.com/[\w.-]+/[\w.-]+/actions", f"github.com/{login}/{repo}/actions", new)
new = re.sub(r"img\.shields\.io/github/v/release/[\w.-]+/[\w.-]+",
             f"img.shields.io/github/v/release/{login}/{repo}", new)
new = re.sub(r"img\.shields\.io/github/license/[\w.-]+/[\w.-]+",
             f"img.shields.io/github/license/{login}/{repo}", new)
if new != text:
    p.write_text(new, encoding="utf-8")
    print("   README обновлён")
else:
    print("   бейджи уже верные")
PY

echo "→ 2/4 git: коммит"
if [ ! -d .git ]; then
  git init -b main
fi
git add -A
if git diff --cached --quiet; then
  echo "   новых изменений нет"
else
  git -c user.email="dev@streamhub.local" -c user.name="Stream Hub" \
      commit -m "chore: публикация репозитория"
  echo "   закоммичено"
fi

echo "→ 3/4 пуш в origin"
URL="https://github.com/${LOGIN}/${REPO}.git"
if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$URL"
else
  git remote add origin "$URL"
fi
echo "   $URL"
git push -u origin main

echo "→ 4/4 тег $TAG (запускает автосборку релиза)"
if git rev-parse "$TAG" >/dev/null 2>&1; then
  echo "   тег уже есть, пропускаю"
else
  git tag "$TAG"
  git push origin "$TAG"
fi

cat <<EOF

Готово ✅
  • репозиторий:  https://github.com/${LOGIN}/${REPO}
  • действия:     https://github.com/${LOGIN}/${REPO}/actions
  • релизы:       https://github.com/${LOGIN}/${REPO}/releases

Через ~5 минут после пуша тега в Releases появятся:
  StreamHub-Setup-1.0.0.exe, StreamHub-1.0.0-portable.exe, StreamHub-1.0.0-linux-x86_64.AppImage
EOF
