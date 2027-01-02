# For upstream

Three bugs that kept every picture from getting through, each of them still in the project's main branch on 2027-01-02. **Nothing here has been sent anywhere.** The patches are in the form of `git format-patch`. They have no `Signed-off-by`, which is for whoever sends them, and an agent wrote them: see what each project asks for about that.

| Patch | Project | Reproducer |
| --- | --- | --- |
| `mesa/0001`: no matrix for RGB to YUV | Mesa, since f5eb8ab71512 | `mesa/reproduce.sh`, in a guest |
| `mesa/0002`: the matrix never arrives on virgl | Mesa | The same, with 0001 applied |
| `virglrenderer/0001`: `fssamp0.wwww` in GLSL | virglrenderer | `virglrenderer/reproduce.sh SOURCE BUILD`, without GPU or guest |

All three are needed for RGBA to NV12 by VA-API in a guest. `../linux/mesa-guest.patch` is the two of Mesa on 26.3.3, with the prototype's fence timelines.

Run on 2027-01-02: Mesa 26.3.3 as it is gave Y 0, U 0, V 0 for a white picture in a guest on an M6, and Y 235, U 128, V 128 with both patches. Each of the two alone was not run in this form. The one of virglrenderer was run on its main branch: FAIL without the patch, PASS with it.
