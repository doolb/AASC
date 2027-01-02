#!/usr/bin/env bash
# 在 Linux 构建 Windows x64、Android arm64 适配器。下载归档均锁定版本和摘要。
set -euo pipefail
BASE="$(cd "$(dirname "$0")/.." && pwd)"
W="${VD_RDP_BUILD_DIR:-$BASE/artifacts/native-rdp/work}"
NDK="${ANDROID_NDK_HOME:-${ANDROID_HOME:-/opt/android-sdk}/ndk/28.2.13676358}"
case "${1:-all}" in
  all) targets=(android win) ;;
  android|win) targets=("$1") ;;
  *) echo "用法 npm run build:rdp -- [android|win|all]" >&2; exit 2 ;;
esac
mkdir -p "$W/deps"
cd "$W"
W="$PWD"
fetch() {
  local file="$1" url="$2" digest="$3"
  if [[ ! -f "$file" ]]; then
    curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$file.partial"
    printf '%s  %s\n' "$digest" "$file.partial" | sha256sum -c -
    mv "$file.partial" "$file"
  fi
  printf '%s  %s\n' "$digest" "$file" | sha256sum -c -
}
fetch freerdp.tar.gz https://codeload.github.com/FreeRDP/FreeRDP/tar.gz/refs/tags/3.35.1 ac5139949c079ffb1ad8ff3dd25df0746f15bd41efd072dbbd66eb0e229e9e77
fetch deps/openssl.tar.gz https://github.com/openssl/openssl/releases/download/openssl-3.5.10/openssl-3.5.10.tar.gz 809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03
fetch deps/zlib.tar.gz https://github.com/madler/zlib/releases/download/v1.4/zlib-1.4.tar.gz 02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584
test -d FreeRDP-3.35.1 || tar xf freerdp.tar.gz
test -d openssl-3.5.10 || tar xf deps/openssl.tar.gz
test -d zlib-1.4 || tar xf deps/zlib.tar.gz
for target in "${targets[@]}"; do
 if [[ ! -f "$target-out/lib/libssl.a" || ! -f "$target-out/lib/libcrypto.a" ]]; then
 (
 set -eu
 prefix="$W/$target-out"
 mkdir -p "$target-ssl" "$prefix"
 cd "$target-ssl"
 if [ "$target" = android ]; then
  export ANDROID_NDK_ROOT="$NDK" PATH="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
  set -- android-arm64 -D__ANDROID_API__=28 -fPIC
 else
  set -- mingw64 --cross-compile-prefix=x86_64-w64-mingw32-
 fi
 ../openssl-3.5.10/Configure "$@" --prefix="$prefix" --libdir=lib no-tests no-docs no-shared no-apps no-dso no-module no-engine no-zlib
 nice -n 12 make -j2 build_libs
 mkdir -p "$prefix/include/openssl" "$prefix/lib"
 cp ../openssl-3.5.10/include/openssl/*.h include/openssl/*.h "$prefix/include/openssl/"
 cp lib*.a "$prefix/lib/"

 )
 fi
cd "$W"
prefix="$W/$target-out"
args=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DBUILD_SHARED_LIBS=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5)
if [ "$target" = android ]; then
 args+=(-DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-28 -DANDROID_STL=c++_static)
else
 args+=(-DUSE_UNWIND=OFF -DCMAKE_C_FLAGS=-D__STDC_NO_THREADS__=1 -DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=x86_64 -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++ -DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres -DCMAKE_FIND_ROOT_PATH="$prefix;/usr/x86_64-w64-mingw32" -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=ONLY)
 if [ ! -f "$prefix/lib/libzs.a" ]; then
  cmake -S zlib-1.4 -B win-z "${args[@]}" -DZLIB_BUILD_EXAMPLES=OFF -DZLIB_BUILD_TESTING=OFF -DZLIB_BUILD_SHARED=OFF
  cmake --build win-z --target install -j2
  ls "$prefix/lib"
 fi
fi
opts=(-DWITH_CLIENT=OFF \
  -DWITH_SERVER=OFF \
  -DWITH_CLIENT_COMMON=OFF \
  -DWITH_CHANNELS=OFF \
  -DWITH_X11=OFF \
  -DWITH_SAMPLE=OFF \
  -DWITH_FFMPEG=OFF \
  -DWITH_SWSCALE=OFF \
  -DWITH_WINPR_JSON=OFF \
  -DWITH_AAD=OFF \
  -DWITH_CUPS=OFF \
  -DWITH_PCSC=OFF \
  -DWITH_KRB5=OFF \
  -DWITH_MANPAGES=OFF \
  -DWITH_SMARTCARD_EMULATE=OFF \
  -DWITH_DSP_FFMPEG=OFF \
  -DWITH_URIPARSER=OFF \
  -DWITH_FUSE=OFF \
  -DWITH_WEBVIEW=OFF \
  -DWITH_OPENH264=OFF \
  -DWITH_LIBUSB=OFF \
  -DWITH_PLATFORM_SERVER=OFF \
  -DWITH_WINPR_TOOLS=OFF \
  -DWITH_GSSAPI=OFF \
  -DWITH_CJSON=OFF \
  -DWITH_CAIRO=OFF \
  -DWITH_CLIENT_SDL=OFF \
  -DWITH_WINPR_UTILS=OFF \
  -DWITH_WINPR_REQUIRE_CREDENTIALS=OFF \
  -DWITH_PKCS11=OFF \
  -DWITH_FAAC=OFF \
  -DWITH_FAAD2=OFF \
  -DWITH_OPUS=OFF \
  -DWITH_VORBIS=OFF \
  -DWITH_LAME=OFF \
  -DWITH_MBEDTLS=OFF \
  -DWITH_SYSTEMD=OFF \
  -DWITH_JPEG=OFF \
  -DWITH_WEBP=OFF \
  -DWITH_SSE2=OFF \
  -DWITH_AVX2=OFF \
  -DWITH_INTERNAL_MD4=ON \
  -DWITH_INTERNAL_MD5=ON \
  -DWITH_INTERNAL_RC4=ON \
  -DWITH_ALSA=OFF \
  -DWITH_PULSE=OFF \
  -DWITH_SDL_AUDIO=OFF \
  -DWITH_SERVER_CHANNELS=OFF \
  -DWITH_CLIENT_CHANNELS=OFF -DBUILD_TESTING=OFF \
  -DWITH_TESTING=OFF \
  -DWITH_CXX=OFF \
  -DWITH_WINPR_CXX=OFF \
  -DWITH_CPACK=OFF -DOPENSSL_ROOT_DIR="$prefix" -DOPENSSL_INCLUDE_DIR="$prefix/include" -DOPENSSL_CRYPTO_LIBRARY="$prefix/lib/libcrypto.a" -DOPENSSL_SSL_LIBRARY="$prefix/lib/libssl.a" -DOPENSSL_USE_STATIC_LIBS=ON -DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=ON)
cmake -S FreeRDP-3.35.1 -B "$target-rdp" "${args[@]}" "${opts[@]}"
nice -n 12 cmake --build "$target-rdp" --target freerdp -j2

src="$W/FreeRDP-3.35.1"
dir="$W/$target-rdp"
prefix="$W/$target-out"
out="$BASE/artifacts/native-rdp"
mkdir -p "$out"
inc=(-I"$dir/include" -I"$src/include" -I"$dir/winpr/include" -I"$src/winpr/include" -I"$prefix/include")
libs=(-Wl,--start-group "$dir/libfreerdp/libfreerdp3.a" "$dir/winpr/libwinpr/libwinpr3.a" "$prefix/lib/libssl.a" "$prefix/lib/libcrypto.a" -Wl,--end-group)
if [ "$target" = android ]; then
 cc="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android28-clang"
 name=libvd_rdp.so
 # ThinLTO 对静态库执行最终代码生成时也须选择模拟线程局部存储。Android 9 无法处理 TLSDESC。
 args=(-fPIC -Wl,-mllvm,-emulated-tls -Wl,-soname,libvd_rdp.so -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,--no-undefined)
 libs+=(-landroid -llog -lz -lm -ldl)
else
 cc=x86_64-w64-mingw32-gcc
 name=vd_rdp.dll
 args=(-Wl,--no-insert-timestamp -DFREERDP_EXPORTS -DWINPR_EXPORTS -D__STDC_NO_THREADS__=1 -D_WIN32_WINNT=0x0A00 -DUNICODE -D_UNICODE -static -static-libgcc)
 libs+=("$prefix/lib/libzs.a" -lws2_32 -lbcrypt -lcrypt32 -lncrypt -lsecur32 -liphlpapi -lrpcrt4 -lwtsapi32 -lwinhttp -lwinmm -luserenv -lshlwapi -lshell32 -lole32 -ladvapi32 -lsetupapi -lversion -lwininet -luuid -lgdi32 -lcomdlg32 -ldbghelp -lntdll -lnetapi32)
fi
"$cc" -std=gnu11 -O2 -Wno-deprecated-declarations -shared -s "${args[@]}" "${inc[@]}" "$BASE/tools/NativeRdp/vd_rdp.c" "${libs[@]}" -o "$dir/$name"
if [ "$target" = android ]; then
 "$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf" -Wr "$dir/$name" >"$dir/relocations.txt"
 if grep -q R_AARCH64_TLS "$dir/relocations.txt"; then
  echo "Android 9 不支持原生 ELF TLS 重定位" >&2
  exit 1
 fi
fi
install -m644 "$dir/$name" "$out/$name"
ls -lh "$out/$name"
done
{
  echo 'FreeRDP 3.35.1 / WinPR — https://github.com/FreeRDP/FreeRDP'
  cat FreeRDP-3.35.1/LICENSE
  echo 'OpenSSL 3.5.10 — https://www.openssl.org'
  cat openssl-3.5.10/LICENSE.txt
  echo 'zlib 1.4 (Windows) — https://www.zlib.net'
  cat zlib-1.4/LICENSE
} > "$BASE/artifacts/native-rdp/NativeRdp-LICENSES.txt"
