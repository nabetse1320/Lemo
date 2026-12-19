# lemo-whisper.exe: whisper.cpp (Vulkan) enlazado estáticamente. Compilar con scripts/build-whisper.mjs.
cmake_minimum_required(VERSION 3.20)
project(lemo-whisper CXX C)

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN ON CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)

add_subdirectory(whisper.cpp)

add_executable(lemo-whisper lemo-whisper.cpp)
target_link_libraries(lemo-whisper PRIVATE whisper ggml)
target_compile_features(lemo-whisper PRIVATE cxx_std_17)
# Sin DLL de libc++ ni de MinGW: un solo exe (vulkan-1.dll la instala el driver de la GPU).
target_link_options(lemo-whisper PRIVATE -static)
