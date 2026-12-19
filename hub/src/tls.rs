/// Installs the ring crypto provider once. reqwest is built with `rustls-no-provider`
/// so the build needs no cmake or clang (probe P0.7).
pub fn init() {
    // Err means a provider is already installed, which is fine.
    let _ = rustls::crypto::ring::default_provider().install_default();
}

use crate::store::write_atomic;
use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use std::path::Path;

/// Cert and key of the HTTPS API, made on first use (self-signed; clients pin the fingerprint).
pub fn load_or_create(
    dir: &Path,
) -> std::io::Result<(CertificateDer<'static>, PrivateKeyDer<'static>)> {
    let (cp, kp) = (dir.join("cert.pem"), dir.join("key.pem"));
    if !cp.exists() || !kp.exists() {
        std::fs::create_dir_all(dir)?;
        let ck = rcgen::generate_simple_self_signed(vec!["lydrad".into(), "localhost".into()])
            .map_err(|_| std::io::Error::other("cert"))?;
        write_atomic(&kp, ck.signing_key.serialize_pem().as_bytes())?;
        write_atomic(&cp, ck.cert.pem().as_bytes())?;
    }
    let bad = |_| std::io::Error::other("tls files are not valid PEM");
    Ok((
        CertificateDer::from_pem_slice(&std::fs::read(cp)?).map_err(bad)?,
        PrivateKeyDer::from_pem_slice(&std::fs::read(kp)?).map_err(bad)?,
    ))
}

/// SHA-256 of the DER cert as `AB:CD:...`, for `token show --fingerprint`.
pub fn fingerprint(dir: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let (cert, _) = load_or_create(dir)?;
    let d = Sha256::digest(cert.as_ref());
    Ok(d.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":"))
}
