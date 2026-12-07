WASI_SDK_PATH ?= /opt/wasi-sdk

../src/webp.wasm: encoder.c Makefile .build/libwebp/CMakeLists.txt
	cmake -S .build/libwebp -B .build/build -G Ninja \
		-DCMAKE_BUILD_TYPE=Release \
		-DCMAKE_TOOLCHAIN_FILE="$(WASI_SDK_PATH)/share/cmake/wasi-sdk-p1.cmake" \
		-DCMAKE_C_FLAGS="-msimd128 -flto" \
		-DBUILD_SHARED_LIBS=OFF -DWEBP_USE_THREAD=OFF \
		-DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF -DWEBP_BUILD_DWEBP=OFF \
		-DWEBP_BUILD_GIF2WEBP=OFF -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF \
		-DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF -DWEBP_BUILD_EXTRAS=OFF \
		-DWEBP_BUILD_LIBWEBPMUX=ON
	cmake --build .build/build --target libwebpmux --parallel
	"$(WASI_SDK_PATH)/bin/clang" -O3 -flto -msimd128 -mexec-model=reactor \
		-Wl,--export=begin,--export=rgba,--export=plane,--export=stride,--export=add,--export=finish \
		-Wl,--export=output_data,--export=output_size,--export=close_encoder \
		-Wl,-z,stack-size=1048576 -Wl,--max-memory=100663296 \
		-I .build/libwebp/src encoder.c .build/build/libwebpmux.a \
		.build/build/libwebp.a .build/build/libsharpyuv.a -lm -o $@

.build/libwebp/CMakeLists.txt:
	mkdir -p .build/libwebp
	curl -fLsS --max-time 60 \
		'https://chromium.googlesource.com/webm/libwebp/+archive/refs/tags/v1.6.0.tar.gz' \
		-o .build/libwebp.tar.gz
	tar -xzf .build/libwebp.tar.gz -C .build/libwebp
