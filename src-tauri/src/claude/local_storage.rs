//! One value in the browser storage of a closed Claude window (`Local Storage/leveldb`).
//!
//! A write adds one record to the end of LevelDB's log and changes no byte that is already there. LevelDB reads the
//! log when the window opens. Only the data blocks that can hold the asked key are decoded.
//! Every part this code does not know is an error, so a new format stops the sync and nothing is written.
//! LevelDB's own lock is not taken: a window that opens meanwhile would find its storage locked.
//! shortcut: a window that opens within the milliseconds of an append can miss that record, and records it adds to the
//! same log can be lost. The caller checks for a running window right before and after. Claude offers no better door.
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const ORIGIN: &[u8] = b"_https://claude.ai\0\x01";
/// Log files are cut in blocks of this size. A record that does not fit goes on in the next block.
const BLOCK: usize = 32 * 1024;
const HEADER: usize = 7;
const PUT: u8 = 1;
/// LevelDB keeps a sequence number in 56 bits.
const MAX_SEQUENCE: u64 = (1 << 56) - 1;

fn bad(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("browser storage: {what}"))
}

/// LevelDB's masked CRC-32C.
fn checksum(parts: &[&[u8]]) -> u32 {
    let mut c = !0u32;
    for b in parts.iter().copied().flatten() {
        c ^= u32::from(*b);
        for _ in 0..8 {
            c = (c >> 1) ^ (0x82f6_3b78 & (c & 1).wrapping_neg());
        }
    }
    (!c).rotate_right(15).wrapping_add(0xa282_ead8)
}

/// Reads from the front of a slice.
struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
    fn take(&mut self, n: usize) -> io::Result<&'a [u8]> {
        if n > self.0.len() {
            return Err(bad("cut short"));
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u32(&mut self) -> io::Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> io::Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn varint(&mut self) -> io::Result<u64> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = self.take(1)?[0];
            v |= u64::from(b & 127) << shift;
            if b < 128 {
                return Ok(v);
            }
        }
        Err(bad("number too long"))
    }
    fn len(&mut self) -> io::Result<usize> {
        usize::try_from(self.varint()?).map_err(|_| bad("length"))
    }
    fn slice(&mut self) -> io::Result<&'a [u8]> {
        let n = self.len()?;
        self.take(n)
    }
}

/// The records of a log or manifest. A damaged or half-written one is an error: nothing may follow it.
fn records(data: &[u8]) -> io::Result<Vec<Vec<u8>>> {
    let (mut out, mut open) = (vec![], None::<Vec<u8>>);
    for block in data.chunks(BLOCK) {
        let mut b = Bytes(block);
        while b.0.len() >= HEADER {
            let sum = b.u32()?;
            let n = u16::from_le_bytes(b.take(2)?.try_into().unwrap());
            let kind = b.take(1)?;
            let part = b.take(n.into())?;
            if checksum(&[kind, part]) != sum {
                return Err(bad("checksum"));
            }
            // 1 whole, 2 first, 3 middle, 4 last
            let mut rec = match (kind[0], open.take()) {
                (1 | 2, None) => vec![],
                (3 | 4, Some(r)) => r,
                _ => return Err(bad("record order")),
            };
            rec.extend_from_slice(part);
            if kind[0] == 1 || kind[0] == 4 {
                out.push(rec);
            } else {
                open = Some(rec);
            }
        }
        // Only a full block may end in padding.
        if !b.0.is_empty() && (block.len() < BLOCK || b.0.iter().any(|x| *x != 0)) {
            return Err(bad("cut short"));
        }
    }
    if open.is_some() {
        return Err(bad("cut short"));
    }
    Ok(out)
}

/// `rec` as log bytes, for a log that is `at` bytes long.
fn frame(mut rec: &[u8], mut at: usize) -> Vec<u8> {
    let (mut out, mut first) = (vec![], true);
    loop {
        let room = BLOCK - at % BLOCK;
        if room < HEADER {
            out.resize(out.len() + room, 0);
            at += room;
            continue;
        }
        let (part, rest) = rec.split_at(rec.len().min(room - HEADER));
        let kind = [match (first, rest.is_empty()) {
            (true, true) => 1,
            (true, false) => 2,
            (false, false) => 3,
            (false, true) => 4,
        }];
        out.extend(checksum(&[&kind, part]).to_le_bytes());
        out.extend((part.len() as u16).to_le_bytes());
        out.extend(kind);
        out.extend(part);
        if rest.is_empty() {
            return out;
        }
        (rec, first, at) = (rest, false, at + HEADER + part.len());
    }
}

/// A key in a table file: the key, then its sequence number and kind in 8 bytes.
fn split_key(k: &[u8]) -> io::Result<(&[u8], u64, u8)> {
    let at = k.len().checked_sub(8).ok_or_else(|| bad("key"))?;
    let tag = u64::from_le_bytes(k[at..].try_into().unwrap());
    Ok((&k[..at], tag >> 8, tag as u8))
}

struct Manifest {
    /// Table number -> smallest and largest key.
    tables: BTreeMap<u64, (Vec<u8>, Vec<u8>)>,
    log: u64,
    sequence: u64,
}

fn manifest(dir: &Path) -> io::Result<Manifest> {
    let name = fs::read_to_string(dir.join("CURRENT"))?;
    let name = name.trim_end();
    if !name.starts_with("MANIFEST-") || name.contains(['/', '\\']) {
        return Err(bad("CURRENT"));
    }
    let mut m = Manifest { tables: BTreeMap::new(), log: 0, sequence: 0 };
    for rec in records(&fs::read(dir.join(name))?)? {
        let mut b = Bytes(&rec);
        while !b.0.is_empty() {
            match b.varint()? {
                1 => {
                    if b.slice()? != b"leveldb.BytewiseComparator" {
                        return Err(bad("key order"));
                    }
                }
                2 => m.log = b.varint()?,
                3 => _ = b.varint()?,
                4 => m.sequence = b.varint()?,
                5 => {
                    b.varint()?;
                    b.slice()?;
                }
                6 => {
                    b.varint()?;
                    m.tables.remove(&b.varint()?);
                }
                7 => {
                    b.varint()?;
                    let n = b.varint()?;
                    b.varint()?;
                    let (lo, hi) = (split_key(b.slice()?)?.0, split_key(b.slice()?)?.0);
                    m.tables.insert(n, (lo.to_vec(), hi.to_vec()));
                }
                // An older log that is still needed: 0 when there is none.
                9 => {
                    if b.varint()? != 0 {
                        return Err(bad("two logs"));
                    }
                }
                _ => return Err(bad("manifest field")),
            }
        }
    }
    Ok(m)
}

type Entries = Vec<(Vec<u8>, Vec<u8>)>;

/// The entries of the table block that `handle` points to.
fn block(table: &[u8], handle: &mut Bytes) -> io::Result<Entries> {
    let (at, n) = (handle.len()?, handle.len()?);
    let mut b = Bytes(table.get(at..).ok_or_else(|| bad("block"))?);
    let raw = b.take(n)?;
    let kind = b.take(1)?;
    if checksum(&[raw, kind]) != b.u32()? {
        return Err(bad("checksum"));
    }
    let data = match kind[0] {
        0 => raw.to_vec(),
        1 => snap::raw::Decoder::new().decompress_vec(raw).map_err(|_| bad("block"))?,
        _ => return Err(bad("compression")),
    };
    // The entries end where the list of restart points starts.
    let tail = data.len().checked_sub(4).ok_or_else(|| bad("block"))?;
    let restarts = Bytes(&data[tail..]).u32()? as usize;
    let end = restarts.checked_mul(4).and_then(|r| tail.checked_sub(r)).ok_or_else(|| bad("block"))?;
    let (mut b, mut key, mut out) = (Bytes(&data[..end]), vec![], vec![]);
    while !b.0.is_empty() {
        let (shared, own, value) = (b.len()?, b.len()?, b.len()?);
        if shared > key.len() {
            return Err(bad("key"));
        }
        key.truncate(shared);
        key.extend_from_slice(b.take(own)?);
        out.push((key.clone(), b.take(value)?.to_vec()));
    }
    Ok(out)
}

/// The newest version of `key` in a table: its sequence number and value (`None`: deleted).
fn find_in_table(table: &[u8], key: &[u8]) -> io::Result<Option<(u64, Option<Vec<u8>>)>> {
    let foot = table.len().checked_sub(48).ok_or_else(|| bad("table"))?;
    let mut foot = Bytes(&table[foot..]);
    if foot.0[40..] != 0xdb47_7524_8b80_fb57u64.to_le_bytes() {
        return Err(bad("table"));
    }
    foot.varint()?;
    foot.varint()?;
    for (last, handle) in block(table, &mut foot)? {
        if split_key(&last)?.0 < key {
            continue;
        }
        for (k, v) in block(table, &mut Bytes(&handle))? {
            let (k, seq, kind) = split_key(&k)?;
            if k == key {
                return Ok(Some((seq, (kind == PUT).then_some(v))));
            }
            if k > key {
                return Ok(None);
            }
        }
    }
    Ok(None)
}

/// A value of claude.ai's browser storage, with what a write needs.
pub struct Item {
    key: Vec<u8>,
    raw: Vec<u8>,
    log: PathBuf,
    log_len: u64,
    sequence: u64,
    pub value: Value,
}

/// `Ok(None)`: this window has no browser storage yet, or no such key in it.
pub fn read(root: &Path, name: &str) -> io::Result<Option<Item>> {
    if !root.join("Local Storage").exists() {
        return Ok(None);
    }
    let dir = root.join("Local Storage").join("leveldb");
    let m = manifest(&dir)?;
    let key = [ORIGIN, name.as_bytes()].concat();
    let mut best: Option<(u64, Option<Vec<u8>>)> = None;
    for (n, _) in m.tables.iter().filter(|(_, (lo, hi))| *lo <= key && key <= *hi) {
        let hit = find_in_table(&fs::read(dir.join(format!("{n:06}.ldb")))?, &key)?;
        if hit.as_ref().map(|h| h.0) > best.as_ref().map(|b| b.0) {
            best = hit;
        }
    }
    let mut logs = vec![];
    for f in fs::read_dir(&dir)? {
        let p = f?.path();
        if p.extension().is_some_and(|e| e == "log") {
            logs.push(p);
        }
    }
    let log = dir.join(format!("{:06}.log", m.log));
    if logs != [log.clone()] {
        return Err(bad("log files"));
    }
    let data = fs::read(&log)?;
    let mut sequence = m.sequence;
    for rec in records(&data)? {
        let mut b = Bytes(&rec);
        let first = b.u64()?;
        let count = b.u32()?;
        if first > MAX_SEQUENCE {
            return Err(bad("sequence"));
        }
        for i in 0..u64::from(count) {
            let kind = b.take(1)?[0];
            if kind > PUT {
                return Err(bad("record"));
            }
            let k = b.slice()?;
            let v = if kind == PUT { Some(b.slice()?) } else { None };
            sequence = sequence.max(first + i);
            if k == key && best.as_ref().is_none_or(|b| first + i >= b.0) {
                best = Some((first + i, v.map(<[u8]>::to_vec)));
            }
        }
        if !b.0.is_empty() {
            return Err(bad("record"));
        }
    }
    if sequence >= MAX_SEQUENCE {
        return Err(bad("sequence"));
    }
    let Some((_, Some(raw))) = best else {
        return Ok(None);
    };
    let text = match raw.split_first() {
        Some((0, t)) if t.len() % 2 == 0 => {
            let units: Vec<u16> = t.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16(&units).map_err(|_| bad("text"))?
        }
        Some((1, t)) => t.iter().map(|b| char::from(*b)).collect(),
        _ => return Err(bad("text")),
    };
    let value = serde_json::from_str(&text)?;
    Ok(Some(Item { key, raw, log, log_len: data.len() as u64, sequence, value }))
}

impl Item {
    /// Nothing was written to the storage since `other` was read.
    pub fn same_as(&self, other: &Item) -> bool {
        self.raw == other.raw && self.log == other.log && self.log_len == other.log_len
    }

    /// Saves `value`. Only for a closed window, right after a `read` that is still `same_as` this one.
    pub fn write(&self, value: &Value) -> io::Result<()> {
        fn varint(out: &mut Vec<u8>, mut n: usize) {
            while n > 127 {
                out.push(n as u8 | 128);
                n >>= 7;
            }
            out.push(n as u8);
        }
        let text = value.to_string();
        let mut val = vec![];
        if text.chars().all(|c| u32::from(c) < 256) {
            val.push(1);
            val.extend(text.chars().map(|c| c as u8));
        } else {
            val.push(0);
            val.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        }
        let mut rec = (self.sequence + 1).to_le_bytes().to_vec();
        rec.extend(1u32.to_le_bytes());
        rec.push(PUT);
        for part in [&self.key, &val] {
            varint(&mut rec, part.len());
            rec.extend(part);
        }
        let mut f = fs::OpenOptions::new().append(true).open(&self.log)?;
        let done = f.write_all(&frame(&rec, self.log_len as usize)).and_then(|()| f.sync_all());
        if done.is_err() {
            // A half record would make LevelDB drop what a later window adds behind it.
            let _ = f.set_len(self.log_len);
        }
        done
    }
}
