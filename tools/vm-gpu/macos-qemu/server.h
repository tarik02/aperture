#pragma once

// Serves the encoder on the loopback listener the launcher passed, and ends the process with
// the launcher.
void server_start(void);

// What marks the guest's textures; NULL where there is none to mark them for.
const char *server_texture_key(void);
