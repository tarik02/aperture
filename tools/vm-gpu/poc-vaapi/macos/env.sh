# In the arm64 guest: the patched Mesa and the tools that `nix build` left in /root.
M=/root/result
export PATH=/root/result-1/bin:$PATH __EGL_VENDOR_LIBRARY_FILENAMES=$M/share/glvnd/egl_vendor.d/50_mesa.json GBM_BACKENDS_PATH=$M/lib/gbm
export LIBVA_DRIVERS_PATH=$M/lib/dri LIBVA_DRIVER_NAME=virtio_gpu VIRGL_DEBUG=nocoherent LD_LIBRARY_PATH=$M/lib
