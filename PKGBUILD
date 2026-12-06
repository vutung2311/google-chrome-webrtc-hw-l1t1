# Maintainer: Tung Vu

pkgname=google-chrome-webrtc-hw-l1t1
pkgver=1.0.0
pkgrel=1
pkgdesc="Chrome external extension unlocking Linux VA-API WebRTC GPU encoding (Meet & Discord)"
arch=('any')
url="https://github.com/chromium/chromium"
license=('MIT')
depends=('google-chrome')
makedepends=('openssl' 'python')
install=google-chrome-webrtc-hw-l1t1.install
source=('manifest.json' 'inject.js' 'pack_crx3.py')
sha256sums=('SKIP' 'SKIP' 'SKIP')

build() {
  local ext_src="$srcdir/ext_src"
  local out_dir="$srcdir/out"
  local key_path="${XDG_DATA_HOME:-$HOME/.local/share}/$pkgname/signing.pem"

  rm -rf "$ext_src" "$out_dir"
  mkdir -p "$ext_src"
  cp "$srcdir/manifest.json" "$ext_src/manifest.json"
  cp "$srcdir/inject.js" "$ext_src/inject.js"

  python3 "$srcdir/pack_crx3.py" \
    --src "$ext_src" \
    --out-dir "$out_dir" \
    --key "$key_path" \
    --crx-install-path "/usr/share/google-chrome/extensions/webrtc-hw-l1t1.crx"
}

package() {
  local ext_id
  ext_id=$(<"$srcdir/out/extension.id")

  install -Dm644 "$srcdir/out/webrtc-hw-l1t1.crx" \
    "$pkgdir/usr/share/google-chrome/extensions/webrtc-hw-l1t1.crx"
  install -Dm644 "$srcdir/out/${ext_id}.json" \
    "$pkgdir/usr/share/google-chrome/extensions/${ext_id}.json"
  install -Dm644 "$srcdir/manifest.json" \
    "$pkgdir/usr/share/google-chrome-webrtc-hw-l1t1/unpacked/manifest.json"
  install -Dm644 "$srcdir/inject.js" \
    "$pkgdir/usr/share/google-chrome-webrtc-hw-l1t1/unpacked/inject.js"
}
