# BIMA Meet — Panduan Setup

Aplikasi meeting online internal: video/audio P2P (PeerJS), chat, share layar, Slide Sinkron (PDF), notulen tersinkron, dan daftar hadir otomatis ke Google Sheet.

**Isi paket**

| File | Fungsi |
|---|---|
| `index.html` | Aplikasi web (logo BIMA sudah tertanam). Upload ke GitHub Pages. |
| `Code.gs` | Backend Google Apps Script (simpan meeting, PIN, hadir, notulen). |

---

## 1. Siapkan Google Sheet + Apps Script

1. Buat **Google Sheet baru**, beri nama misalnya `BIMA Meet - Data`.
2. Menu **Ekstensi → Apps Script**. Hapus isi `Code.gs` bawaan, lalu tempel seluruh isi file `Code.gs` dari paket ini. Simpan.
3. Klik ikon gerigi **Setelan proyek** → **Zona waktu**: pilih `(GMT+08:00) Makassar` (atau zona waktu kantor).
4. Di editor, pilih fungsi **`setup`** → klik **Jalankan**. Izinkan akses saat diminta.
   Sheet `Meeting`, `Kehadiran`, `Notulen`, dan `ActionItem` akan dibuat otomatis.
5. Klik **Terapkan → Deployment baru** → jenis **Aplikasi web**:
   - Jalankan sebagai: **Saya**
   - Yang memiliki akses: **Siapa saja**
6. Klik **Terapkan**, lalu salin **URL aplikasi web** (berakhiran `/exec`).

> Setiap kali `Code.gs` diubah, buat ulang melalui **Terapkan → Kelola deployment → Edit → Versi baru**, supaya URL tetap sama.

## 2. Sambungkan aplikasi ke GAS

Buka `index.html` dengan editor teks, cari bagian **KONFIGURASI** (di awal `<script>`), lalu isi:

```js
GAS_URL: 'https://script.google.com/macros/s/XXXXXXXX/exec',
```

Kalau `GAS_URL` dibiarkan kosong, aplikasi berjalan dalam **mode uji**: data hanya tersimpan di browser itu sendiri. Mode ini bisa dicoba dengan membuka dua tab di browser yang sama.

## 3. Upload ke GitHub Pages

1. Buat repo baru (misalnya `bima-meet`) atau pakai repo GitHub Pages yang sudah ada.
2. Upload `index.html` ke repo.
3. **Settings → Pages → Branch: main / root → Save**.
4. Aplikasi bisa dibuka di `https://<username>.github.io/bima-meet/`.

HTTPS dari GitHub Pages wajib ada, karena kamera dan mikrofon hanya bisa dipakai di halaman HTTPS.

## 4. (Disarankan) Tambahkan TURN server

Tanpa TURN, sebagian peserta di jaringan kantor yang ketat atau di provider seluler tertentu bisa gagal tersambung (di tile muncul "Belum tersambung").

1. Daftar gratis di **metered.ca** → menu TURN Server → buat kredensial (kuota gratis bulanan).
2. Salin `urls`, `username`, dan `credential`, lalu tambahkan ke `ICE_SERVERS` di `index.html`:

```js
ICE_SERVERS: [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'turn:XXXX.relay.metered.ca:443', username: 'USER', credential: 'PASS' },
  { urls: 'turns:XXXX.relay.metered.ca:443?transport=tcp', username: 'USER', credential: 'PASS' }
],
```

## 5. (Opsional) PeerServer sendiri

Secara default aplikasi memakai server signaling gratis milik PeerJS (tanpa jaminan uptime). Kalau nanti dipakai rutin, pasang server sendiri di VPS:

```bash
docker run -d -p 9000:9000 peerjs/peerjs-server
```

Lalu isi di `index.html` (dengan HTTPS lewat reverse proxy):

```js
PEER_SERVER: { host: 'peer.domainanda.co.id', port: 443, path: '/', secure: true },
```

---

## Cara pakai

**Host**
1. Buka aplikasi → tab **Buat Meeting Baru** → isi judul, nama, dan PIN (4–8 angka).
2. Kode room dan link undangan muncul. Bagikan link, dan kirim PIN **secara terpisah**.
3. Untuk mengakhiri meeting: **Keluar → Akhiri meeting untuk semua**. Notulen otomatis tersimpan dan jam keluar semua peserta tercatat.

**Peserta**
1. Buka link (kode room terisi otomatis) → isi nama → **Lanjut**.
2. Masukkan **PIN** → **Gabung Meeting**.

**Fitur di dalam room**

| Fitur | Keterangan |
|---|---|
| Mic / Kamera | Kamera mati secara default. Maksimal 4 kamera menyala bersamaan. |
| Share layar | Mode dokumen (5 fps), tajam untuk slide, gambar, dan Excel. Hanya satu presenter dalam satu waktu. Hanya di laptop/PC. |
| Slide Sinkron | Simpan PPT sebagai PDF lalu pilih file-nya. File dikirim sekali, setelah itu hanya nomor slide yang dikirim. Navigasi pakai tombol atau panah ← →. |
| Chat | Pesan ke semua peserta. Peserta yang baru masuk menerima 50 pesan terakhir. |
| Notulen | Semua peserta bisa mengedit dan perubahannya tersinkron. **Simpan ke Sheet** menyimpan ke sheet `Notulen` dan `ActionItem`. **Ekspor MoM** membuka versi cetak (simpan sebagai PDF). |
| Hadir | Jam masuk/keluar dicatat otomatis. **Ekspor Excel** mengunduh file .xlsx. |
| Host | Peserta yang paling awal masuk. Kalau host keluar, peran host pindah otomatis ke peserta berikutnya. |

## Batasan

- Nyaman sampai **12–15 peserta** dengan audio saja (batas room diatur `MAX_PESERTA` di `Code.gs`, default 15).
- Video, audio, dan chat langsung antar browser dan tidak direkam.
- 5 kali salah PIN berturut-turut membuat room terkunci 10 menit.
- Browser yang didukung: Chrome, Edge, Firefox, dan Safari terbaru. Share layar tidak tersedia di HP.

## Struktur Google Sheet

| Sheet | Kolom |
|---|---|
| Meeting | Kode Room, Judul, Host, PIN Hash, Salt, Maks Peserta, Status, Dibuat, Selesai |
| Kehadiran | ID, Kode Room, Nama, Peer ID, Masuk, Keluar, Durasi (menit), Terakhir Aktif |
| Notulen | Kode Room, Judul, Tanggal, Agenda, Catatan, Disimpan Oleh, Disimpan Pada |
| ActionItem | Kode Room, No, Tugas, PIC, Target, Status, Disimpan Pada |

PIN tidak disimpan dalam bentuk asli, hanya hash SHA-256 dengan salt.
