set -euo pipefail
library=$1
assets=$2
prefix=/org/webkit/inspector/UserInterface/
gresource list "$library" | while read -r resource; do
  case $resource in
    "$prefix"*)
      file=$assets/${resource#"$prefix"}
      mkdir -p "$(dirname "$file")"
      gresource extract "$library" "$resource" > "$file"
      ;;
  esac
done

test -s "$assets/Main.js"
grep -qF 'WI.sharedApp.initialize();' "$assets/Main.html"
sed -i -e '/^<head>$/a\    <meta name="referrer" content="no-referrer">' \
  -e '/<script src="Main.js"/i\    <script src="Session.js"></script>' \
  -e '/<script>$/,/^    <\/script>$/c\    <script src="Start.js"></script>' "$assets/Main.html"
grep -qF 'src="Start.js"' "$assets/Main.html"
grep -qF 'src="Session.js"' "$assets/Main.html"
