<div align="center">

# patterncraft

**Kendi kod kalıpların; her projeye uyarlanmış, derlemeyle doğrulanmış.**

[![npm](https://img.shields.io/npm/v/@ozkurtomer/patterncraft?color=cb3837&logo=npm)](https://www.npmjs.com/package/@ozkurtomer/patterncraft)
[![CI](https://github.com/ozkurtomer/patterncraft/actions/workflows/ci.yml/badge.svg)](https://github.com/ozkurtomer/patterncraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.12-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-server-8A2BE2)
![Ollama](https://img.shields.io/badge/Ollama-local%20LLM-000000)

</div>

<p align="center">
  <img src="docs/demo.gif" alt="patterncraft demo" width="800">
</p>

patterncraft, daha önce yazdığın yardımcı sınıfları, middleware'leri, API istemcilerini ve mimari
şablonları indeksler; üzerinde çalıştığın projenin kurallarına (namespace, loglama, hata tipleri,
isimlendirme dili, biçim) göre uyarlar, yedek alarak yazar ve derleme geçene kadar kendi hatasını
düzeltir. Projedeki iyi bir kodu da yeni, yeniden kullanılabilir bir kalıba dönüştürebilir.

**CLI** ve **MCP sunucusu** olarak çalışır, hazır bir **Claude Code skill** dosyasıyla gelir.
**Ollama ile lokal modeller** (`qwen2.5-coder`) ya da **OpenAI/Anthropic uyumlu API'ler** ile çalışır.

> English: [README.md](README.md)

## Neden

İyi kod eski repolarda unutulur. Yeni projeye kopyalanınca namespace, import, logger tipi, hata
yönetimi ve isimlendirme uyuşmazlıkları çıkar. patterncraft bu kalıpları tek bir aranabilir
kütüphanede tutar ve sıkıcı uyarlama işini korkuluklarla bir ajana yaptırır:

- Yazmadan önce değişiklikler **sahnelenir ve diff gösterilir**, sonra **yedek** alınarak yazılır; tek komutla **geri alınır**
- Ajan **proje kökünün dışına çıkamaz** (path traversal + symlink koruması; `.git`, `node_modules`, `bin`, `obj`, `.env` yasak)
- **Doğrulama komutunu model seçemez**, otomatik tespit edilir (`dotnet build`, `tsc --noEmit`, `npm run typecheck`…)
- **max_iterations** ve **en fazla 3 self-healing denemesi**, her adım terminalde loglanır
- Kalıp çıkarırken **gizli bilgiler modele gitmeden önce lokalde maskelenir**

## Kurulum

Node.js 22.12+ gerekir.

```bash
npm install -g @ozkurtomer/patterncraft     # `patterncraft` ve `pcraft` komutlarını PATH'e ekler
patterncraft init --with-examples
patterncraft search retry
```

Kurmadan denemek için: `npx @ozkurtomer/patterncraft <komut>`.

Claude Code eklentisi olarak (skill + MCP sunucusu):

```text
/plugin marketplace add ozkurtomer/patterncraft
/plugin install patterncraft@patterncraft
```

Kaynaktan kurulum:

```bash
git clone https://github.com/ozkurtomer/patterncraft.git
cd patterncraft
npm install          # dist/ klasörünü de derler
npm link
```

## Model yapılandırması

`~/.patterncraft/config.yaml`:

```yaml
library:
  - ~/.patterncraft/library
llm:
  provider: ollama              # ollama | openai | anthropic
  model: qwen2.5-coder:14b
agent:
  maxIterations: 8
  maxFixAttempts: 3
```

```bash
ollama pull qwen2.5-coder:14b
patterncraft doctor             # model cevap veriyor mu kontrol eder
```

OpenAI uyumlu bir sunucu için `provider: openai`, `baseUrl`, `apiKeyEnv: OPENAI_API_KEY`;
Anthropic için `provider: anthropic`, `model: claude-sonnet-5-5`, `apiKeyEnv: ANTHROPIC_API_KEY`.
Anahtarın kendisi dosyaya yazılmaz, sadece ortam değişkeninin adı yazılır.

## CLI örnekleri

```bash
# Önizleme: diff gösterir, plan kaydeder, hiçbir şey yazmaz
patterncraft add "retry client" --into ./api/Nabiz.Infrastructure/Http --dry-run

# Kaydedilen planı aynen uygula (LLM'e tekrar sormadan), sonra doğrula
patterncraft add --plan <plan-id> --into ./api/Nabiz.Infrastructure/Http

# Etkileşimli: diff'i gösterir, [y]es / [n]o / [a]lways sorar
patterncraft add dotnet-correlation-logging --into ./api/Nabiz.Api/Middleware \
  --instructions "SERVICE_NAME Nabiz.Api olsun, log mesajları Türkçe"

# LLM olmadan: yer tutucular + klasörden türetilen namespace
patterncraft add angular-api-interceptor --into ./web/src/app/core/http --no-llm \
  --set NETWORK_ERROR_MESSAGE="Sunucuya ulaşılamadı."

# Mevcut koddan kalıp çıkar
patterncraft extract ./api/Nabiz.Api/Middleware/HataYonetimi.cs --id dotnet-error-middleware --tag hata

# Geri al
patterncraft rollback --root .
```

Projeye özel doğrulama komutu için kökte `.patterncraft.yaml`:

```yaml
verify: dotnet build Nabiz.slnx -nologo -v q && dotnet test api/Nabiz.Tests --no-build
```

## Claude Code ile kullanım

```bash
cd ~/Desktop/Projects/Nabiz
patterncraft init --claude      # .claude/skills/patterncraft/SKILL.md ve .mcp.json ekler
# ya da global olarak:
claude mcp add patterncraft -- patterncraft mcp
```

Sonra doğal dille iste:

- "Kütüphanemdeki retry kalıbını Infrastructure katmanına ekle."
- "Correlation id loglama kalıbımı API'ye ekle ve Program.cs'e bağla."
- "Bu HataYonetimi middleware'ini kalıp olarak kaydet."

MCP araçları: `search_patterns`, `inspect_pattern`, `inspect_target`, `apply_pattern`, `write_file`,
`run_verification`, `extract_pattern`, `save_pattern`, `reindex_library`, `rollback`.

## Projeyi nasıl tanıyor

`inspect_target` şunları çıkarır: stack (.NET, Angular, Ionic/Capacitor, Expo, Node, Go, Rust, Swift),
en yakın `.csproj`'un `RootNamespace`'i + klasör yolundan namespace, file-scoped namespace ve primary
constructor kullanımı, girinti (`.editorconfig` dahil), tırnak/noktalı virgül, **isimlendirme dili**
(Türkçe kod tabanında yeni tipler Türkçe adlandırılır), logger (`ILogger<T>`, Serilog, pino…), mevcut
hata tipleri (`BulunamadiHatasi` gibi), test framework'ü, benzer dosyalar ve doğrulama komutu.

## Hazır örnek kalıplar

| id | stack | ne yapar |
| --- | --- | --- |
| `dotnet-http-retry-handler` | ASP.NET Core | Exponential backoff + jitter + `Retry-After` destekli `DelegatingHandler` |
| `dotnet-result-problemdetails` | ASP.NET Core | `Result<T>`, tipli hatalar, exception hiyerarşisi, `IExceptionHandler` → ProblemDetails |
| `dotnet-correlation-logging` | ASP.NET Core | Correlation ID middleware, log scope, HttpClient'a taşıma, JSON console log |
| `angular-api-interceptor` | Angular | Fonksiyonel interceptor: correlation header, retry, ProblemDetails → `ApiError` |

Mimari, dizin yapısı ve kalıp formatının ayrıntıları için [README.md](README.md).

## Katkı

[CONTRIBUTING.md](CONTRIBUTING.md) · Güvenlik bildirimi: [SECURITY.md](SECURITY.md)

İşine yaradıysa bir ⭐ başkalarının da bulmasına yardım eder.

## Lisans

[MIT](LICENSE) © ozkurtomer
