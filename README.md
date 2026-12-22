# ANKA AI CONNECT 1.1 — APK Builder

MCP Streamable HTTP sunucusu. Araçlar:
- `hello`
- `text_analyzer`
- `json_validator`
- `build_apk`: Android Gradle proje ZIP'inden debug APK üretir.

## Dağıtım
Bu sürüm Android SDK + JDK içeren Docker imajı kullanır. Build için ciddi RAM/CPU ve disk alanı gerekir; ücretsiz/uykuya geçen hostinglerde APK derlemesi zaman aşımına uğrayabilir.

Docker ile:
```bash
docker build -t anka-ai-connect .
docker run --rm -p 3000:3000 \
  -e PUBLIC_BASE_URL=https://SENIN-DOMAININ.com \
  -v anka-artifacts:/app/artifacts \
  anka-ai-connect
```
MCP URL: `https://SENIN-DOMAININ.com/mcp`

## APK üretme
ChatGPT'deki `build_apk` aracına Android Studio/Gradle projenin ZIP dosyasını Base64 olarak ver. ZIP içinde `gradlew`, `settings.gradle` veya `settings.gradle.kts` ve Android modülü bulunmalı. Araç `assembleDebug` çalıştırır ve APK indirme URL'si döndürür.

**Önemli:** Bu işlem ZIP içindeki Gradle betiklerini çalıştırır. Yalnızca sana ait/güvendiğin projeleri yükle. Bu sunucuyu herkese açık, kimlik doğrulamasız bırakma. Üretim ortamında kullanıcı kimlik doğrulaması, kota, dosya saklama süresi, derleme sandbox'ı ve kaynak limitleri ekle. Bu başlangıç sürümü APK yükleme/inceleme veya imzalı release derlemesi yapmaz.
