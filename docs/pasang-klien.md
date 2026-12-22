# Pasang chatyclinic untuk klinik klien

Setiap klinik klien dapat salinan sendiri di VPS yang sama. Salinan klien ada data, akaun staf, nombor WhatsApp, kunci Claude (kos) dan domain sendiri. Staf klien tidak boleh melihat chat klinik anda, dan staf anda tidak boleh melihat chat klinik klien.

Contoh di bawah menggunakan nama `amal` dan domain `chat.klinikamal.com`. Tukar kepada nama klien anda.

## Apa klien perlu sediakan

1. **Domain atau subdomain** yang dihalakan ke VPS: rekod **A** `chat.klinikamal.com` → IP VPS (rujuk hPanel → VPS → Overview).
2. **Nombor WhatsApp baru** yang tidak digunakan dalam aplikasi WhatsApp. Jangan pindahkan nombor yang sedang digunakan.
3. **Meta app sendiri**, dalam Business portfolio klien, dengan WhatsApp. Klien yang memiliki app itu.
4. **Kunci Claude API sendiri**, supaya kos Claude ditanggung klien.
5. **FAQ klinik**: waktu operasi, alamat, perkhidmatan dan harga.
6. (Pilihan) Gmail dengan app password, untuk emel staf dan laporan mingguan.

## Langkah di VPS

Jalankan setiap arahan satu demi satu di Browser terminal hPanel.

1. Salin kod daripada salinan anda (fail `.env` dan data anda tidak ikut disalin):

```bash
git clone -b claude/magical-mccarthy-tac0g1 /opt/clinic-chatbot /opt/clinic-chatbot-amal
```

2. Tetapkan sumber kemas kini sama seperti salinan anda:

```bash
git -C /opt/clinic-chatbot-amal remote set-url origin "$(git -C /opt/clinic-chatbot remote get-url origin)"
```

3. Hidupkan dashboard klien:

```bash
cd /opt/clinic-chatbot-amal && DASHBOARD_HOST=chat.klinikamal.com KLINIK_NAMA="Klinik Amal" KLINIK_TELEFON="011-1111 2222" KLINIK_ALAMAT="No 1, Jalan Contoh, Johor Bahru" bash deploy/setup-docker.sh
```

4. Buka `https://chat.klinikamal.com/dashboard/` dan cipta akaun pertama **sendiri**. Akaun pertama menjadi pemilik: hanya pemilik nampak Laporan kos, Storan dan Aktiviti latih bot. Selepas itu, jemput klien sebagai master admin di halaman Pengguna.

5. Sambungkan WhatsApp klien. Masukkan kunci klien bila diminta:

```bash
cd /opt/clinic-chatbot-amal && bash deploy/setup-whatsapp.sh
```

6. Dalam Meta app klien, tetapkan:
   - Webhook URL: `https://chat.klinikamal.com/whatsapp/webhook`
   - Privacy policy URL: `https://chat.klinikamal.com/dashboard/privasi.html`

7. Daftar nombor klien:

```bash
cd /opt/clinic-chatbot-amal && bash deploy/daftar-nombor.sh
```

8. (Pilihan) Emel staf:

```bash
cd /opt/clinic-chatbot-amal && bash deploy/setup-email.sh
```

## Sebelum bot dibuka kepada pesakit

- **Latih bot → FAQ**: isi FAQ klinik klien. Salinan klien bermula dengan FAQ kosong, bukan FAQ Teratai.
- **Cawangan**: semak nama klinik dan Phone number ID.
- **Jualan**: tambah pakej. Hidupkan susulan automatik jika klien setuju.
- Hantar mesej ujian dari telefon lain dan semak jawapan bot.

## Kemas kini

Kemas kini setiap salinan secara berasingan:

```bash
cd /opt/clinic-chatbot-amal && git pull && bash deploy/setup-docker.sh
```

## Nota

- Tempahan ke Fatih dan jadual KlinikOS hanya berfungsi jika klien menggunakan sistem itu. Tanpanya, bot mengumpul butiran dan staf klien yang membuat susulan.
- Setiap salinan menggunakan RAM dan ruang cakera VPS sendiri. Semak ruang di halaman Storan.
