# Card fonts (merge note)

Upstream `*.font` files are binary. This repository is pushed through a
UTF-8-only channel, so they are stored base64-encoded as `*.font.b64`
(byte-identical after decoding; verify with sha256 against upstream
robertnisipeanu/idrive-apps commit 1c96bd5). `make target` runs
`decode-fonts` first to restore `fonts/*.font` before packaging.
