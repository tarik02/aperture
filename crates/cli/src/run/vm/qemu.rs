use std::{path::Path, process::Stdio};

use anyhow::bail;
use tokio::process::Command;

use super::{Guest, Options, host, run_dir::RunDir};

pub(super) fn configure(
    command: &mut Command,
    kit: &Path,
    guest: &Guest,
    files: &RunDir,
    options: &Options,
    port: u16,
) -> anyhow::Result<()> {
    let (default_memory, default_cpus) = if options.serves() {
        (3072, host::CPUS_SERVING)
    } else {
        (2048, 2)
    };
    let memory = options.memory_mib.unwrap_or(default_memory);
    command
        // QEMU resolves firmware and shared libraries relative to the kit directory.
        .current_dir(kit)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .args(["-name", "Aperture-GPU", "-no-reboot", "-nodefaults"])
        .args(["-cpu", "host", "-smp"])
        .arg(options.cpus.unwrap_or(default_cpus).to_string())
        .arg("-m")
        .arg(memory.to_string())
        .args(host::memory(memory))
        .arg("-kernel")
        .arg(guest.boot.join("kernel"))
        .arg("-initrd")
        .arg(guest.boot.join("initrd"))
        .arg("-append")
        .arg(format!("{} quiet panic=1", host::KERNEL))
        .arg("-serial")
        .arg(format!("file:{}", utf8(&files.path("guest.log"))?))
        .args(["-device", "virtio-net-pci,netdev=net,romfile=", "-netdev"])
        .arg(format!("user,id=net,hostfwd=tcp:127.0.0.1:{port}-:7900"));

    let config = files.path("config.raw");
    let disks = [guest.session.as_path(), &guest.mesa, &config];
    for (number, disk) in disks.into_iter().chain(guest.runner.as_deref()).enumerate() {
        command
            .arg("-drive")
            .arg(format!(
                "file={},format=raw,if=none,id=disk{number},readonly=on",
                utf8(disk)?.replace(',', ",,")
            ))
            .arg("-device")
            .arg(format!("virtio-blk-pci,drive=disk{number}"));
    }
    Ok(())
}

fn utf8(path: &Path) -> anyhow::Result<&str> {
    match path.to_str() {
        Some(path) => Ok(path),
        None => bail!("{} is not a UTF-8 path QEMU accepts", path.display()),
    }
}
