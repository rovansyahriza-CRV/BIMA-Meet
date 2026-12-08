# BIMA Meet — Panduan Setup

Aplikasi meeting online internal: video/audio P2P (PeerJS), chat, share layar, Slide Sinkron (PDF), notulen tersinkron, dan daftar hadir otomatis ke Google Sheet.

Login memakai **nama karyawan + PIN Digital Badge** (kolom `DigitalPIN` atau `DigitalPin` di `karyawanTbl` Supabase, sama seperti modul Set Lokasi), diverifikasi di sisi server oleh Apps Script lewat RPC `meet_login`. Hak membuat meeting dari kode PIC `MEET`/`ALL` di `paswordTbl`.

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
4. Di editor, pilih fungsi **`setup`** → klik **Jalankan**. Izinkan akses saat diminta, termasuk izin **"terhubung ke layanan eksternal"** (dipakai untuk cek PIN ke Supabase).
   Sheet `Meeting`, `Kehadiran`, `Notulen`, dan `ActionItem` akan dibuat otomatis, dan baris judulnya disesuaikan ke versi terbaru.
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

`SUPABASE_URL` dan `SUPABASE_KEY` sudah terisi dengan project Fusion4 SmartGate. Key ini publishable key, yang memang aman dipasang di halaman web.

## 3. Upload ke GitHub Pages

1. Buat repo baru (misalnya `bima-meet`) atau pakai repo GitHub Pages yang sudah ada.
2. Upload `index.html` ke repo.
3. **Settings → Pages → Branch: main / root → Save**.
4. Aplikasi bisa dibuka di `https://<username>.github.io/bima-meet/`.

HTTPS dari GitHub Pages wajib ada, karena kamera dan mikrofon hanya bisa dipakai di halaman HTTPS.

## 4. (Wajib) Pasang TURN server

**Pilihan utama: Cloudflare Realtime TURN** (gratis 1.000 GB/bulan, server global).
1. Di dash.cloudflare.com buka **Realtime → TURN Server → Create**, beri nama (mis. BIMA Meet).
2. Salin **Turn Token ID** dan **API Token**.
3. Di Apps Script buka **Setelan proyek (ikon gerigi) → Properti skrip → Tambahkan properti skrip**: `CF_TURN_KEY_ID` = Turn Token ID, `CF_TURN_TOKEN` = API Token. Jangan tulis di kode.
4. Jalankan **`testTurn`**. Log harus menampilkan `Memakai Cloudflare TURN` dan `OK, ...`.

Kalau properti Cloudflare kosong atau gagal, aplikasi otomatis memakai Metered di bawah ini sebagai cadangan.

**Alternatif tanpa kartu: ExpressTURN** (gratis 1 TB/bulan, kredensial tetap).
1. Daftar di expressturn.com, salin **username**, **password**, dan alamat server dari dashboard.
2. Di Script Properties isi `TURN_USERNAME`, `TURN_PASSWORD`, dan `TURN_URLS` berisi daftar alamat dipisah koma, misalnya `turn:relay1.expressturn.com:3478?transport=udp,turn:relay1.expressturn.com:3478?transport=tcp,turns:relay1.expressturn.com:443?transport=tcp` (pakai alamat yang tertera di dashboardmu).
3. Jalankan **`testTurn`**.

**Cadangan: Metered**

Tanpa TURN, peserta yang berada di jaringan berbeda (WiFi kantor dengan data seluler, beda provider, jaringan kantor yang ketat) sering **tidak bisa tersambung**. Gejalanya, kotak peserta tertahan di "Menyambung…" atau "Gagal tersambung".

1. Daftar gratis di **https://dashboard.metered.ca/signup** (gratis 20 GB per bulan, tanpa kartu kredit) dan beri nama app, misalnya `bimameet`.
2. Di dashboard buka menu **TURN Server**, lalu klik **Add New Credential** kalau belum ada.
3. Salin **Username** dan **Password** kredensial (klik Reveal untuk melihat password).
4. Isi di bagian atas **`Code.gs`** (bukan di index.html, supaya password tidak terlihat publik):
   ```js
   TURN_USERNAME: 'username dari Metered',
   TURN_PASSWORD: 'password dari Metered',
   ```
   Cara lain: isi `TURN_API_URL` dengan URL API kredensial Metered (`https://NAMAAPP.metered.live/api/v1/turn/credentials?apiKey=...`).
5. Di editor Apps Script, jalankan fungsi **`testTurn`** lalu lihat **Log eksekusi**. Harus muncul `OK, ... server TURN/STUN diterima`.
6. **Terapkan → Kelola deployment → Edit → Versi baru → Terapkan.**

Kredensial TURN dikirim ke peserta saat mereka masuk room. Saat `setup()` atau `testTurn` dijalankan, username dan password otomatis disimpan di **Script Properties**, jadi saat `Code.gs` diganti versi baru, kredensial tidak perlu diisi ulang.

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

**Host** (hanya karyawan dengan kode PIC `MEET` atau `ALL` di paswordTbl)
1. Buka aplikasi → tab **Buat Meeting Baru** → isi judul.
2. Pilih **Mulai sekarang**, atau **Jadwalkan** lalu isi tanggal, jam, durasi, dan agenda (opsional).
3. Cari dan pilih nama Anda → masukkan PIN Digital Badge → **Buat & Masuk** / **Jadwalkan Meeting**.
4. Kode room dan link undangan muncul. Untuk meeting terjadwal, tersedia tombol **Google Calendar** dan **Unduh .ics** supaya jadwal masuk ke kalender beserta pengingat 15 menit sebelumnya.
5. **Lihat jadwal meeting saya** (isi nama dan PIN dulu) menampilkan meeting terjadwal dan yang sedang berlangsung milik Anda, dengan tombol **Masuk**, **Salin undangan**, dan **Batalkan**.

**Jadwal Meeting di halaman depan:** di tab Buat Meeting Baru, panel kiri menampilkan meeting terjadwal 14 hari ke depan dan yang sedang berlangsung (judul, jam, host). Kalau jadwal baru bentrok dengan yang sudah ada, muncul peringatan, tapi tetap bisa dijadwalkan. Tombol **Gabung** langsung membuka form gabung untuk room itu.

**Aturan meeting terjadwal**
- Peserta bisa masuk mulai **15 menit sebelum jadwal**. Kalau lebih awal, mereka akan diberi tahu jam bukanya.
- Pembuat meeting dan karyawan dengan PIC `MEET`/`ALL` bisa membuka room lebih awal.
- Begitu orang pertama masuk, status berubah dari **Terjadwal** menjadi **Aktif**, dan timer meeting dihitung dari saat itu.
- Agenda yang diisi saat menjadwalkan otomatis muncul di tab Notulen.
- Meeting yang dibatalkan tidak bisa dimasuki lagi.
3. Untuk mengakhiri meeting: **Keluar → Akhiri meeting untuk semua**. Notulen otomatis tersimpan dan jam keluar semua peserta tercatat.

**Peserta** (semua karyawan aktif di karyawanTbl yang punya PIN Digital Badge)
1. Buka link (kode room terisi otomatis) → **Lanjut**.
2. Cari dan pilih nama Anda → masukkan **PIN Digital Badge** → **Gabung Meeting**.

**Fitur di dalam room**

| Fitur | Keterangan |
|---|---|
| Mic / Kamera | Kamera mati secara default. Maksimal 4 kamera menyala bersamaan. |
| Share layar | Mode dokumen (5 fps), tajam untuk slide, gambar, dan Excel. Hanya satu presenter dalam satu waktu. Hanya di laptop/PC. |
| Indikator pembicara | Label hijau **"🎙 Nama sedang bicara"** di atas galeri (dan mengambang di pojok kiri atas saat layar penuh), garis hijau di kotak pembicara, dan urutan galeri otomatis: peserta yang baru bicara pindah ke depan. Tombol **Fokus pembicara** membuat kotak pembicara aktif tampil besar. |
| Antrean angkat tangan | Peserta yang angkat tangan masuk antrean berurutan (tab **Peserta**), dan nomor urutnya tampil di kotak peserta (✋ 1, ✋ 2). Host bisa klik **Persilakan** (peserta mendapat pemberitahuan "Giliran Anda bicara" dan tangannya turun otomatis) atau **Turunkan**. |
| Matikan mic peserta | Host (pembuat meeting / PIC MEET/ALL) bisa mematikan mic satu peserta atau **semua peserta** dari tab Peserta. Peserta menyalakan sendiri mic-nya saat ingin bicara, karena host tidak bisa menyalakan mic orang lain demi privasi. |
| Layar penuh | Saat ada presentasi (share layar atau Slide Sinkron), klik **Layar penuh**, tekan **F**, atau klik dua kali pada layar presentasi. Tombol mic, kamera, share, slide, tangan, chat, dan keluar mengambang di bawah, sedangkan navigasi slide di atas. Keduanya otomatis tersembunyi setelah 3 detik dan muncul lagi saat mouse digerakkan atau layar disentuh. Keluar dengan **Esc** atau tombol keluar layar penuh. |
| Slide Sinkron | Simpan PPT sebagai PDF lalu pilih file-nya. File dikirim sekali, setelah itu hanya nomor slide yang dikirim. Navigasi pakai tombol atau panah ← →. |
| Chat | Pesan ke semua peserta. Peserta yang baru masuk menerima 50 pesan terakhir. |
| Notulen | Agenda dan tabel **Hasil Pembahasan** (No., Topik Bahasan, PIC, Status, Target Date, Remarks). Hanya **pembuat meeting** dan karyawan dengan **PIC MEET/ALL** yang bisa menulis. Peserta lain hanya bisa membaca (dicek juga di server), tapi tetap bisa menandatangani setelah final. **Simpan ke Sheet** menyimpan ke sheet `Notulen` dan `Pembahasan`. |
| Impor MoM dari Excel | Di tab Notulen, PIC klik **Unduh template Excel** lalu isi sheet `MoM` (baris Agenda, tabel No., Topik Bahasan, PIC, Status, Target Date, Remarks). **Impor dari Excel** membaca file .xlsx/.xls/.csv: kolom dikenali dari judulnya (huruf besar/kecil bebas, `Keterangan`/`Catatan` dianggap Remarks), status dinormalkan ke Open/On Progress/Closed/Info, Target Date bisa berupa tanggal Excel, 18/12/2026, atau 18 Des 2026 (teks lain seperti "ASAP" disimpan apa adanya). Pilih **Ganti semua** atau **Tambahkan**, lalu lanjut finalisasi → tanda tangan → PDF seperti biasa. |
| Format Excel MoM lain | Tidak harus template BIMA Meet. Baris judul tabel cukup berisi kolom topik (`Topik Bahasan`, `Discussion`, `Pembahasan`, `Uraian`) dan `PIC`/`Status`; kolom `Item`/`No`, `Target Date`/`Date Needed`, `Remarks` dikenali otomatis. Sel gabungan dan sub-poin menjorok ikut terbaca. Baris tanpa nomor, PIC, status dan tanggal disambung ke topik di atasnya. Nomor bertingkat (2.1, A.) dipertahankan di depan teks topik. Agenda diambil dari baris `Agenda:` atau `Purpose:`. Logo di kepala dokumen diabaikan. |
| Gambar di MoM | Gambar yang ditempel di Excel (JPG/PNG/screenshot, Paste as Picture) ikut diimpor dan ditempelkan ke topik yang barisnya tepat di atas gambar. Gambar di atas judul tabel (mis. logo) diabaikan. Chart asli Excel dan gambar EMF/WMF tidak bisa dibaca, jadi copy lalu **Paste Special → Picture** dulu. PIC juga bisa klik **+ Foto** di tiap topik. Gambar dikecilkan otomatis (maks. 1280 px), disimpan di Google Drive folder *BIMA Meet - Lampiran MoM*, dan tampil di bawah baris topiknya di tampilan review dan PDF. Batas: 30 gambar per topik, 120 per MoM. |
| Akses notulen sementara | Di tab Peserta, PIC/host klik **Akses MoM** di nama peserta (misalnya presenter) supaya ia bisa mengisi notulen, impor Excel, tambah foto, dan menampilkan notulen ke peserta. Klik **Cabut akses MoM** untuk mematikannya. Finalisasi dan akhiri meeting tetap hanya untuk PIC MEET/ALL. Akses berlaku selama peserta itu ada di meeting (keluar-masuk lagi berarti perlu diberi ulang) dan dicatat di kolom *Akses Notulen* sheet Kehadiran. |
| Tampilkan notulen ke peserta | PIC klik **Tampilkan notulen ke semua peserta**: semua peserta melihat notulen dalam bentuk dokumen (mirip PDF) yang ikut berubah langsung saat PIC mengedit, bisa dibuat layar penuh, ditutup, dan dibuka lagi. PIC tetap melihat panel edit di sampingnya. **Hentikan tampilan** menutupnya untuk semua. |
| Finalisasi & tanda tangan | Host klik **Finalisasi & minta tanda tangan**: isi MoM dikunci dan diberi hash SHA-256. Tiap peserta klik **Tanda tangani MoM**. Status siapa yang sudah/belum tanda tangan tampil langsung. **Revisi MoM** membuka edit lagi, dan tanda tangan lama tidak berlaku untuk versi berikutnya. |
| Ekspor MoM (PDF) | Format abu-abu tua + oranye: header (No. Dok, versi), info meeting (Subjek, tanggal, waktu, host, notulis), Peserta, Agenda, tabel Hasil Pembahasan dengan warna status, dan kotak tanda tangan digital QR. Sebelum final, PDF diberi tanda DRAFT. |
| Verifikasi QR | Scan QR di PDF untuk membuka `?verify=SIG-XXXX`, yang menampilkan penanda tangan, waktu, versi, dan status **SAH** atau **TIDAK BERLAKU** (kalau MoM sudah direvisi). |
| Foto profil | Tab **Peserta → Ganti foto**. Foto dipotong jadi kotak, dikecilkan, lalu disimpan di sheet `Profil` atas ID karyawan, sehingga otomatis terpakai lagi di meeting berikutnya sampai diganti atau dihapus. Kalau belum diatur, dipakai foto Digital Badge (kalau ada), lalu inisial nama. |
| Hadir | Jam masuk/keluar dicatat otomatis. **Ekspor Excel** mengunduh file .xlsx. |
| Host | Pembuat meeting, walaupun keluar lalu masuk lagi. Kalau pembuat meeting tidak ada di room, peserta paling awal yang jadi host. |
| Akhiri meeting | Tombol **Keluar → Akhiri meeting untuk semua** tersedia untuk pembuat meeting dan PIC MEET/ALL. Status meeting jadi **Selesai** dan room tidak bisa dimasuki lagi. Meeting yang ditinggal semua peserta lebih dari 30 menit juga otomatis ditutup. |

## Batasan

- Nyaman sampai **12–15 peserta** dengan audio saja (batas room diatur `MAX_PESERTA` di `Code.gs`, default 15).
- Video, audio, dan chat langsung antar browser dan tidak direkam.
- 5 kali salah PIN membuat akun karyawan terkunci 15 menit. Penghitung salah PIN ini sama dengan login portal Fusion4.
- Satu karyawan hanya tercatat satu kali per room. Kalau gabung ulang (refresh atau pindah perangkat), sesi lamanya otomatis ditutup.
- Browser yang didukung: Chrome, Edge, Firefox, dan Safari terbaru. Share layar tidak tersedia di HP.

## Struktur Google Sheet

| Sheet | Kolom |
|---|---|
| Meeting | Kode Room, Judul, Host, ID Host, Jadwal Mulai, Durasi (menit), Agenda, Maks Peserta, Status (Terjadwal/Aktif/Selesai/Dibatalkan), Dibuat, Dimulai, Selesai |
| Kehadiran | ID, Kode Room, ID Karyawan, Nama, Peer ID, Masuk, Keluar, Durasi (menit), Terakhir Aktif, Jabatan, Hak MoM |
| Notulen | Kode Room, Judul, Tanggal, Agenda, Catatan, Disimpan Oleh, Disimpan Pada, Status, Versi, MoM Hash, Difinalisasi Oleh, Difinalisasi Pada |
| Pembahasan | Kode Room, No, Topik Bahasan, PIC, Status (Open/On Progress/Closed/Info), Target Date, Remarks, Disimpan Pada, Lampiran (ID file gambar). Sheet versi lama otomatis disisipi kolom Target Date. |
| Lampiran | ID File (Google Drive), Kode Room, Nama File, Ukuran (KB), Lebar, Tinggi, Diunggah Oleh, Waktu. Hanya file yang terdaftar di sini yang bisa dibuka peserta room tersebut. |
| Profil | ID Karyawan, Nama, Foto (gambar kecil ±10–40 KB), Diubah |
| TandaTangan | Kode Verifikasi, Kode Room, Judul, ID Karyawan, Nama, Jabatan, Waktu, MoM Hash, Versi |

PIN tidak pernah disimpan di Google Sheet. Pencocokan PIN dilakukan oleh fungsi `meet_login` di Supabase.

## Fungsi Supabase yang dipakai

| RPC | Fungsi |
|---|---|
| `meet_search_karyawan(p_query, p_host_only)` | Cari nama karyawan aktif yang punya PIN Digital Badge (maks. 8 hasil), beserta tanda boleh membuat meeting. `p_host_only` hanya menampilkan PIC MEET/ALL. Dipanggil langsung dari browser. |
| `meet_can_host(p_pic)` | `true` kalau kolom PIC berisi token `MEET` atau `ALL` (dipisah koma/titik koma, huruf besar/kecil sama saja). |
| `meet_login(p_id, p_pin)` | Verifikasi PIN Digital Badge (cocok dengan `DigitalPIN` atau `DigitalPin`), kembalikan nama, jabatan, foto badge, dan hak host. Dipanggil dari Apps Script. |

Ketiga fungsi ini fungsi baru khusus BIMA Meet. Fungsi portal Fusion4 yang sudah ada tidak diubah.
