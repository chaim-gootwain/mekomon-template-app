#!/usr/bin/env bash
# בונה את app.bundle.js מכל קובצי js/ לפי סדר הטעינה, ומעדכן cache-busting.
set -e
ORDER="api icons app notifications alerts leads lead-delete lead-deal lead-import ai prospects customers customer-picker deals card-recurring customer-tags customer-contacts customer-merge invoices invoice-charge agents sales ads graphics-proof issues issue-print issue-entry issue-expenses pdf-import subscriptions classified import-complete issue-billing monthly-billing approve-import articles article-layout billing collections finance finance-hub invoice-reconcile customer-statement ad-proof print-verify auto-invoice preprint-check ad-status weekly-review customer-comm whatsapp-cloud customer-files customer-tasks attendance agent-perf agent-brief agent-bar daily-lesson reports admin payroll-engine payroll invoice-chat manager-agent sales-hub team-chat pending-invoice-popup newsletter"
> app.bundle.js
for name in $ORDER; do
  echo "/* ===== js/$name.js ===== */" >> app.bundle.js
  cat "js/$name.js" >> app.bundle.js
  printf '\n\n' >> app.bundle.js
done
node -c app.bundle.js
# הסרת הערות מהקובץ הנפרס: שרתי סינון (אתרוג וכד') מוחקים שורות מהערות
# עברית עם מרכאות ושוברים את הקוד. ההערות נשארות בקוד המקור — רק לא נשלחות.
if npx --yes terser@5.44.0 app.bundle.js --format comments=false,beautify=true -o app.bundle.stripped.js 2>/dev/null; then
  mv app.bundle.stripped.js app.bundle.js
  node -c app.bundle.js
  echo "✓ comments stripped"
else
  echo "⚠ terser unavailable — deploying with comments"
fi
# טביעת אצבע לבדיקת שלמות בדפדפן (check.html בדיקה 8)
HASH=$(sha256sum app.bundle.js | cut -d' ' -f1)
BYTES=$(wc -c < app.bundle.js)
printf '{"sha256":"%s","bytes":%s}' "$HASH" "$BYTES" > bundle.hash.json
# COMMIT_REF = Netlify, CF_PAGES_COMMIT_SHA = Cloudflare Pages; בלי שניהם — חותמת זמן
V="${COMMIT_REF:-${CF_PAGES_COMMIT_SHA:-$(date +%s)}}"; V="${V:0:12}"
sed -i "s#app.bundle.js?v=[A-Za-z0-9]*#app.bundle.js?v=$V#" index.html
sed -i "s#css/style.css?v=[A-Za-z0-9]*#css/style.css?v=$V#" index.html
sed -i "s#css/theme.css?v=[A-Za-z0-9]*#css/theme.css?v=$V#" index.html
echo "✓ built app.bundle.js  (version $V)"

# ---------- Cloudflare Pages ----------
# ב-Netlify האתר מתפרסם מכל הריפו ("." ב-netlify.toml) והקבצים הפנימיים נחסמים
# בהפניות. ב-Cloudflare בונים תיקיית dist עם הקבצים הציבוריים בלבד.
# רץ רק כש-Cloudflare בונה (CF_PAGES=1) או בבקשה מפורשת (BUILD_DIST=1),
# כך שבנייה ב-Netlify לא משתנה בכלל.
# הגדרות הפרויקט ב-Cloudflare: Build command = bash build.sh, Build output = dist
if [ -n "${CF_PAGES:-}" ] || [ "${BUILD_DIST:-}" = "1" ]; then
  rm -rf dist
  mkdir dist
  tar -cf - \
    --exclude=./dist --exclude=./.git --exclude=./.github --exclude=./.claude \
    --exclude=./cloudflare --exclude=./migrations --exclude=./supabase --exclude=./netlify \
    --exclude=./tests --exclude=./tools --exclude=./beni --exclude=./node_modules \
    --exclude=./__pycache__ --exclude=./build.sh --exclude=./setup_instance.py \
    --exclude=./tokenize.py --exclude=./netlify.toml --exclude='./*.md' \
    --exclude=./.gitignore --exclude=./instance.config --exclude='./.env*' \
    . | tar -xf - -C dist
  # קובצי js/*.js הם קוד המקור של הבאנדל — לא מוגשים (רק js/vendor)
  find dist/js -maxdepth 1 -type f -name '*.js' -delete 2>/dev/null || true
  cp cloudflare/_redirects cloudflare/_headers dist/
  # 404.html חובה: בלעדיו Cloudflare מחזיר index.html עם 200 לכל כתובת חסרה,
  # והמסכים שבודקים 404 (למשל /.netlify/functions/* במופע בלי הפונקציה) נשברים.
  [ -f dist/404.html ] || cp cloudflare/404.html dist/404.html
  echo "✓ built dist/ for Cloudflare Pages ($(find dist -type f | wc -l) files)"
fi
