# Snapchat API — реверс-инженерный обзор

**Источник:** `snapchat-14.33.1.0-5play.apk` (208 502 615 байт, Android, arm64-v8a + armeabi-v7a)
**Метод извлечения:** jadx 1.4.7 (полная декомпиляция: 72 523 класса, 98 961 `.java`-файлов, 64 ошибки), разбор DEX-строкового пула, `strings` по нативным `.so`, decompress Zstandard-модулей Valdi (`assets/*.valdimodule`, 655 модулей → 629 208 строк).
**Машиночитаемые приложения:** [`snapchat_api.json`](snapchat_api.json), [`snapchat_api.csv`](snapchat_api.csv)
**Итоговые цифры:** 169 RPC-сервисов / 471 метод, 178 REST-путей по 33 хостам, 386 уникальных хостов, 420 внутренних duplex-пар «хост → путь».

> Всё ниже — статический анализ клиента. Реальные имена методов/путей могут отличаться на стороне сервера; часть путей собирается динамически (через gateway-прокси), поэтому они приведены как «логические» пути RPC.

### TL;DR — что реально нужно, если хочется «подключиться»

| Вопрос | Ответ |
|---|---|
| Главный вход | `https://auth.snapchat.com/snap_token/api/api-gateway` (POST, protobuf-тело, путь в отдельном параметре) |
| Главный gRPC-хост | `gcp.api.snapchat.com:443` и `aws.api.snapchat.com:443` |
| Формат RPC-пути | `<protobuf.package>.Service/Method` |
| Транспорт | Cronet, HTTP/3 (QUIC) → HTTP/2, protobuf-encode |
| Токен | snap token (`__xsc_local__snap_token`), OAuth scope = `snap_token/api/<scope>` |
| Логин | `snapchat.janus.api.LoginService/AppLogin` (gRPC) или legacy `/scauth/*` |
| Сообщения | `messagingcoreservice.MessagingCoreService/*` (22 метода) |
| Медиа | `cf-st.sc-cdn.net/d/...`, `bolt-gcdn.sc-cdn.net/3/...`, upload-loc: `snapchat.content.v2.MediaDeliveryService` |
| Реклама | `usc.adserver.snapads.com/v1/register`, `/v2/init`, `/v2/batch_track`, pixel `tr.snapchat.com/p` |
| Телеметрия | `app-analytics-v2.snapchat.com/analytics/bz2` |


---

## 1. Архитектура: четыре транспортных канала

Snapchat **не** является «обычным REST-клиентом». В APK одновременно сосуществуют четыре независимых канала:

| # | Канал | Транспорт | Кто реализует | Где видно |
|---|-------|-----------|---------------|-----------|
| 1 | **ProtoSnap / gRPC** | gRPC поверх HTTP/2 и QUIC (IETF + Google QUIC), Cronet | нативный `libclient.so` (46 МБ) + `snapchat.client.grpc.UnifiedGrpcService` | `<service>/<Method>` пути, `rmf("Service", "host:443")` |
| 2 | **REST через Snap-Token Gateway** | HTTPS (okhttp / Cronet), protobuf-тела | `com.snap.*.*HttpInterface`, `SnapHttpInterface` | `https://auth.snapchat.com/snap_token/api/<scope>` + путь в теле/аргументе |
| 3 | **Duplex (real-time streams)** | долгоживущие двунаправленные потоки | `com.snapchat.client.duplex.DuplexClient`, `snap.duplex.StreamingService` | `<internal-host>.snap/<path>` |
| 4 | **Media / CDN (Bolt)** | HTTP(S), CDN-обход | `bolt-http/resolve`, `cf-st.sc-cdn.net`, `bolt-gcdn.sc-cdn.net` | URL-загрузчики, asset manifests |

### 1.1 gRPC-слой (основной)

Сервис описывается тройкой **(service-name, host:port, path-prefix)** прямо в байткоде:

```java
// defpackage/b16.java:62
rmf r = new rmf("subscription.shop.SubscriptionShop", "aws.api.snapchat.com:443",
                "subscription.shop.SubscriptionShop");
... r.l(methodProto, ...);

// com/snap/commerce/lib/fragments/attachmentpicker/...:55
new rmf("com.snapchat.showcase.wire.service.ShowcaseGrpcService", "gcp.api.snapchat.com:443")
```

Формат RPC-пути — `<protobuf-package>.<ServiceName>/<MethodName>`:

```
/messagingcoreservice.MessagingCoreService/DeltaSync
/com.snapchat.atlas.gw.AtlasGw/GetFriends
/snapchat.janus.api.LoginService/AppLogin
/games.services.Api/ReadStorage
```

Из `libclient.so` извлечены **78** реальных RPC-путей (31 сервис), из DEX-строк — ещё **~90** сервисов со списком методов (всего **312** методов в `snapchat_api.json`).

**Health-check:** `/grpc.health.v1.Health/Watch` — стандартный gRPC health endpoint.

### 1.2 Snap-Token API Gateway (REST-фасад)

Большая часть «HTTP»-вызовов клиента идёт в один и тот же адрес, а **реальный путь передаётся отдельным параметром**:

```java
// com/snap/lenses/infocard/data/a.java:26
this.a.a("https://auth.snapchat.com/snap_token/api/api-gateway",
         token, path.concat("/info_card/serve_lens_info_cards"), body);
```

Это gateway-прокси: клиент авторизуется snap-токеном, а gateway маршрутизирует запрос к внутреннему RPC-сервису. Поэтому в документации пути ниже перечислены как «логические» (`/unlocks/add_unlock`, `/map/orbis/v1/getOrbisStory` и т. п.).

**Scope-enum (`defpackage/yrv0.java`)** — полный список «зон доступа» токена:

| Scope (константа) | Base URL |
|---|---|
| `BLIZZARD` | `https://auth.snapchat.com/snap_token/api/blizzard` |
| `STORIES_MIXER` | `.../snap_token/api/stories-mixer` |
| `GTQ_UNLOCKABLES` | `.../snap_token/api/gtq-unlockables` |
| `BUSINESS_ACCOUNTS` | `.../snap_token/api/business-accounts` |
| `PUPPY` | `.../snap_token/api/puppy-cms` |
| `API_GATEWAY` | `.../snap_token/api/api-gateway` |
| `SNAP_KIT` | `.../snap_token/api/snap-connect-snap-kit` |
| `LOGIN_KIT` | `.../snap_token/api/snap-connect-login-kit` |
| `EAGLE` | `.../snap_token/api/eagle` |
| `MULTI_SCOPE` | `.../snap_token/api/multi-scope` |
| `DEV` | `https://auth.snapchat.com/oauth2/api/internal-dev` |
| `HERMOSA` | `https://auth.snapchat.com/oauth2/api/hermosa` |

**OAuth-ресурсы (для сторонних интеграций):**

```
https://auth.snapchat.com/oauth2/api/user.bitmoji.avatar
https://auth.snapchat.com/oauth2/api/user.display_name
https://auth.snapchat.com/oauth2/api/hermosa
https://auth.snapchat.com/oauth2/api/internal-dev
```

**Bitmoji / SnapKit OAuth flow:**

```
POST /oauth2/sc/auth        (auth request)
POST /oauth2/sc/approval    (approve)
POST /oauth2/sc/denial      (deny)
```

### 1.3 Duplex — realtime-канал

Внутренние (не DNS-резолвимые извне) хосты, используемые как логические идентификаторы стримов:

| Логический хост | Путь | Назначение |
|---|---|---|
| `mcs.snap` | `/messagingcoreservice.MessagingCoreService/ConversationListenHeartbeat` | heartbeat слушания диалога |
| `pcs.snap` | `/send-transient-message` | транзитные (ephemeral) сообщения |
| `friend-activity.snap` | `/set-activity` | активность друга |
| `ge-realtime-connect.snap` | `/friends-online-trigger` | «кто онлайн» |
| `viewport-prod.snap` / `viewport-prod.prod.snap` | `/rpc/viewport` | Snap Map viewport |
| `placediscovery-prod.snap` | — | place discovery |
| `placeservice-prod.snap` | — | places service |

Публичные equivalents: `viewport-prod.mesh.sc-corp.net/rpc/viewport`, `placediscovery-prod.mesh.sc-corp.net`, `placediscovery-stage.mesh.sc-corp.net`, `placeservice-prod.mesh.sc-corp.net`, `placeservice-staging.mesh.sc-corp.net`, `mapstyle.mesh.sc-corp.net`, `music-cms.mesh.sc-corp.net/media/v1/track_audio/{id}`, `web3-web.mesh.sc-corp.net/lens/{id}`.

### 1.4 Транспортные детали (Cronet)

Из конфига внутри `libclient.so`:

```json
{"QUIC":{
  "client_connection_options":"TBBR",
  "host_whitelist":"asia-southeast1-ping-gcp.api.snapchat.com,asia-south1-gcp.api.snapchat.com,cloudflare.sc-cdn.net,us-east4-gcp-ineg.api.snapchat.com,...,i.snapchat.com,cf-st.sc-cdn.net",
  "host_whitelist_version_pref":"h3",
  "idle_connection_timeout_seconds":240,
  "migrate_sessions_early_v2":true
}}
```

То есть: **HTTP/3 (h3) предпочтителен**, fallback — HTTP/2, поддерживаются QUIC v43/46/50/51, IETF draft-29 и RFC v1, миграция соединений при смене сети.

---

## 2. Хосты и окружения

### 2.1 Основные API-хосты

| Хост | Cloud | Тип |
|---|---|---|
| `gcp.api.snapchat.com` | GCP | основной gRPC/REST |
| `aws.api.snapchat.com` | AWS | основной gRPC/REST |
| `us-central1-gcp.api.snapchat.com` | GCP us-central1 | ads, analytics, events, charms, web3 |
| `us-east1-aws.api.snapchat.com` | AWS us-east1 | payouts, highlights, insights, story-service |
| `us-east4-gcp.api.snapchat.com` | GCP us-east4 | `bq/network_ping` |
| `europe-west1-gcp.api.snapchat.com` | GCP eu | `ad_delivery_insights/get_serve_description` |
| `asia-southeast1-gcp.api.snapchat.com`, `asia-south1-gcp.api.snapchat.com`, `us-east1-gcp.api.snapchat.com` | GCP | региональные |
| `ingress-us-east1-aws.api.snapchat.com` | AWS | `/rpc/viewport` |
| `aws-proxy-gcp.api.snapchat.com` | AWS→GCP | прокси |
| `api.snapchat.com` | — | легаси API |
| `auth.snapchat.com` | — | OAuth + snap_token + gateway |
| `accounts.snapchat.com` | — | аккаунты, пароль, удаление |
| `sks.snapchat.com` | — | Fidelius-ключи (`/registerKey`, `/retrieveKey`) |
| `mvm.snapchat.com`, `se.snapchat.com` | — | вспомогательные |
| `snapchat-payments-gateway.snapchat.com` | — | платежи |
| `app-analytics.snapchat.com`, `app-analytics-v2.snapchat.com`, `app-analytics-dev.snapchat.com` | — | телеметрия |
| `tr.snapchat.com` | — | ad pixel (`/p`, `/cm/si`, `/v2/wv`) |
| `adsapi.snapchat.com` | — | ads creative API |
| `adserver.snapads.com`, `usc|use|euw|ase.adserver.snapads.com`, `adserver.staging.snapads.com`, `adserver.shadow.snapads.com` | Snap Ads | рекламный сервер |
| `map.snapchat.com`, `web.snapchat.com` | — | Snap Map |
| `premium-stories.snapchat.com`, `pro-stories.snapchat.com`, `pro-accounts.snapchat.com` | — | Stories / Publisher |
| `story.snapchat.com` | — | `/p`, `/u/...`, `/o/...` |
| `search.sc-jpl.com`, `ms.sc-jpl.com`, `scm.sc-jpl.com` | внутренняя инфраструктура | `/rpc/searchservice`, `/rpc/lensservice` |
| `gtq.sct.snap-dev.net`, `gtq-test.sct.snap-dev.net`, `gtq6.sct.sc-prod.net`, `shadow-dot-gtq.sct.sc-prod.net` | — | GTQ (unlockables) |
| `jaguar-prod.snapchat.com`, `jaguar-dev.snapchat.com` | — | ranking/jaguar feed |

**Стейджинг / dev-хосты (присутствуют в клиенте):**
`staging-aws.api.snapchat.com`, `staging-gcp.api.snapchat.com`, `staging-us-central1-gcp.api.snapchat.com`, `us-central1-gcp-api.sc-gw-dev.snapchat.com`, `us-east1-aws-api.sc-gw-dev.snapchat.com`, `us-east1-aws-gateway.sc-gw-dev.snapchat.com`, `search-staging.sc-jpl.com`, `ms-staging.sc-jpl.com`, `premium-stories.snap-dev.net`, `pro-stories-dev.snap-dev.net`, `tiger.snap-dev.net`, `local.sc-jpl.com`, `web-lens.snap.local`.

**Allow-list доменов** (из `defpackage/ien.java`) — полезна как полный перечень «своих» зон:

```
api.snapchat.com, api.sc-gw.com, duplex.snapchat.com, gateway.sc-gw.com,
sc-gw-dev.snapchat.com, sc-gw-dev.com
snapchat.com, snapads.com, sc-jpl.com, sc-jpl.net, sc-cdn.net, sc-prod.net,
sc-gw.com, sc-gw-dev.com, snapkit.com
app.snapchat.com, gcs.sc-cdn.net, mvm.snapchat.com, se.snapchat.com,
sks.snapchat.com, auth.snapchat.com, snapchat-payments-gateway.snapchat.com,
storage.googleapis.com, geofilter.storage.googleapis.com,
lens-storage.storage.googleapis.com, goog.sc-cdn.net, gcdn-st.sc-cdn.net,
s.sc-cdn.net, bolt-gcdn.sc-cdn.net, adserver*.snapads.com (usc/use/euw/ase/staging/shadow),
gtq.sct.sc-prod.net, gtq-test.sct.snap-dev.net, shadow-dot.gtq.sct.sc-prod.net,
gcp.api.snapchat.com, us-central1-gcp.api.snapchat.com, us-east4-gcp.api.snapchat.com,
europe-west1-gcp.api.snapchat.com, asia-southeast1-gcp.api.snapchat.com,
us-east1-gcp.api.snapchat.com, cognac-prod.appspot.com, tr.snapchat.com,
community-lens.storage.googleapis.com, snapchat-commerce-public-readable.storage.googleapis.com,
feelinsonice-hrd.appspot.com, scm.sc-jpl.com, app-analytics*.snapchat.com,
g-test[1-4].sc-cdn.net
```

---

## 3. Аутентификация и аккаунт

### 3.1 Логин / регистрация (Janus)

**gRPC:** `snapchat.janus.api.*`

| Сервис | Методы |
|---|---|
| `snapchat.janus.api.LoginService` | `AppLogin`, `AppLoginAnswerChallenge`, `FetchLoginOptions`, `LoginWith1TLv1`, `LoginWith1TLv3`, `LoginWithPassword`, `ReactivateAccount`, `SendChannelVerificationCode`, `SendLoginCode`, `SendODLVCode`, `SendTwoFACode`, `VerifyChannel`, `VerifyLoginCode`, `VerifyODLV`, `VerifyTwoFA` |
| `snapchat.janus.api.RegistrationService` | `AppRegisterAnswerChallenge`, `GetPreferredVerificationMethod`, `RegisterWithGoogle`, `RegisterWithPhoneEmail`, `RegisterWithUsernamePassword` |
| `snapchat.janus.api.AccountRecoveryService` | `AccountRecoveryRequestCode`, `AccountRecoveryVerifyCode` |
| `snapchat.janus.api.ChallengeOrchestrationService` | `VerifyChallenge` |

**Legacy REST** (`/scauth/...` через gateway):

```
/scauth/droid/logout              /scauth/otp/droid/logout
/scauth/reauth                   /scauth/validate
/scauth/change_password          /scauth/change_password_pre_login
/scauth/get_password_strength/use_snaptoken
/scauth/get_password_strength_pre_login
/scauth/tfa/enable_otp           /scauth/tfa/enable_sms
/scauth/tfa/enable_sms_send_code /scauth/tfa/disable_otp
/scauth/tfa/disable_sms          /scauth/tfa/forget_all_devices
/scauth/tfa/forget_one_device    /scauth/tfa/generate_recovery_code
/scauth/tfa/get_verified_devices
/scauth/1tl/get                  /scauth/1tl/delete      (1-tap login)
/loq/register_v2                 /loq/and/change_email
/loq/phone_verify_pre_login      /loq/verify_deeplink_request
```

**Аккаунт (accounts.snapchat.com):**

```
POST /accounts/client_native_auth
GET  /accounts/welcome
POST /accounts/password_reset_request
POST /accounts/delete_account
GET  /v2/download-my-data
GET  /v2/my-subscription
```

**Сессии и passkeys:**

| Сервис | Методы |
|---|---|
| `com.snapchat.auth.proto.user_sessions.AuthSessionManagementExternalService` | `GetDevicesWithSessionsExternal`, `RevokeSessionsOnDeviceExternal` |
| `snapchat.auth.passkey.api.external.PasskeyExternalService` | `EnrollPasskey`, `GetPasskeyEnrollmentOptions`, `ListPasskeys`, `RevokePasskey` |
| `snapchat.auth.twofa.api.external.TwoFaExternalService` | `GetTwoFaSettings` |
| `com.snapchat.auth.proto.tivs.TivService` | `InAppApproval`, `LogTivNotificationDisplayed`, `LogTivNotificationReceived` |
| `com.snapchat.auth.proto.tpa.ThirdPartyAccessService` | `RecordThirdPartyAccessAction` |
| `snapchat.identity.PermissionSettingsMesh` | `UpdatePermissionSettings` |

**Snap Token (прямые protobuf-эндпоинты):**

```
POST https://auth.snapchat.com/snap_token/pb/snap_access_tokens
POST https://auth.snapchat.com/snap_token/pb/snap_session
GET  https://auth.snapchat.com/scauth/validate     (UserSessionValidationHttpInterface.validateSession)
```

**Двойная проверка / E2EE ключи (Fidelius):**

```
https://sks.snapchat.com/registerKey
https://sks.snapchat.com/retrieveKey
```

| Сервис | Методы |
|---|---|
| `snapchat.fidelius.FideliusIdentityService` | `InitializeDeviceKey`, `InitializeWebKey`, `GetFriendKeys` |
| `snapchat.fidelius.FideliusRecryptService` | `InitiateRecrypt`, `PollRecrypt`, `AcknowledgeRecrypt`, `RecryptAssistance` |

**Device attestation / anti-abuse:**

| Сервис | Методы |
|---|---|
| `snap.security.ArgosService` | `GetTokens` |
| `snap.security.duplex.SecurityDuplexService` | `AckHermodEvent`, `SubmitHermodClientPayload` |
| `snap.security.caid.CAIDService` | `NotifyCAID` |
| `snapchat.complianceengine.api.ComplianceEngineService` | `AnswerChallenge` |

---

## 4. Messaging (ядро)

### 4.1 `messagingcoreservice.MessagingCoreService` (22 метода, нативный клиент)

```
BatchDeltaSync, BatchUpdateContentMessages, CreateContentMessage, CreateConversation,
DeltaSync, FetchMessagesByID, FetchQuotedMessagesByIDs, GetAdConversations, GetGroups,
GetTopGroups, GetTopPublicGroupsForUser, GetTrendingPublicGroups, JoinPublicGroup,
LeavePublicGroup, QueryConversationMetadata, QueryConversations, QueryMessageWindow,
SendTypingNotification, SyncConversations, UpdateContentMessage, UpdateConversation,
ConversationListenHeartbeat   (duplex)
```
Realtime-часть — `ConversationListenHeartbeat` через duplex (`mcs.snap`).

### 4.2 Friends / Atlas

| Сервис | Методы / путь | Хост |
|---|---|---|
| `com.snapchat.atlas.gw.AtlasGw` | `GetFriends`, `GetFollowers`, `GetBlockedUsers`, `GetUserIdByUsername`, `GetUserSaturnMetadata`, `GetFriendsSaturnMetadata`, `GetSnapchatterPublicInfo`, `GetUserRecentlyActive`, `GetFriendsUserScore`, `SyncFriendData`, `SetUserDisplayName`, `InitializeMerlin`, `AcceptTermsOfUse` | gcp/aws |
| `FriendingHttpInterface` | `/ami/friends`, `/ph/find_friends`, `/bq/find_friends_reg`, `/bq/suggest_friend` | gateway |
| `BqSuggestFriendHttpInterface` | `/suggest_friend_high_availability`, `/suggest_friend_high_quality`, `/suggest_friend_notification`, `/bq/suggest_friend` | gateway |
| `snapchat.bfs.api.PinBestFriendService` | `PinBestFriend`, `UnpinBestFriend` | gcp |
| `ContactsHttpInterface` | `/loq/contact`, `/loq/contact_logging`, `/bq/snaptag_download` | gateway |
| `snapchat.local.verrazano.SearchService` | `Search`, `ForwardGeocode` | `search.sc-jpl.com/rpc/searchservice`, `/rpc/lensservice` |

### 4.3 Safety / abuse

| Сервис | Методы |
|---|---|
| `snapchat.abuse.support.ReportService` | `SendReport` |
| `snapchat.abuse.support.AppealService` | `CheckExistingOpenAppeal`, `SubmitAppeal` |
| `snapchat.abuse.support.ReformSchoolService` | `GetQuiz`, `ScoreQuiz` |
| `snapchat.abuse.conversationsafety.ConversationSafetyService` | `GetConvoSafetyPrompt` |
| `com.snapchat.pie.trustsafety.proto.SafetyGatewayService` | `GetVerdicts` |
| `snapchat.cameos.bloops.BloopsService` | `SetPolicy`, `DeleteData` |
| `SnapAirHttpInterface` | `/snapair/noauth/getSignedUrl`, `/c2r/create_protobuf` (crash-отчёты) |

---

## 5. Stories / Discover / Spotlight

| Сервис | Методы |
|---|---|
| `ranking.serving.frontier.FrontierService` | `StoriesForMixedFeed`, `BatchStoriesForMixedFeed` |
| `ranking.storymanagement.StoryManagementFrontendService` | `CreateHighlight`, `AddTileToSpotlight`, `GetPinnedContent`, `PinContent` |
| `ranking.storymanagement.StoryManagementGatewayService` | `ContentClientCacheSync` |
| `ranking.serving.jaguar.feed.FeedCardService` | `BatchGetFeedCardsByOwners` |
| `ranking.communityorg.CommunityOrgService` | `LookupOrganization`, `LookupCommunities`, `CreateCommunityGroupChat`, `ListCommunityGroupChats`, `GetCommunityPublicMetadata`, `GetSearchTerms`, `SortCommunityMembers`, `JoinWaitlist`, `LeaveWaitlist`, `SyncWaitlist` |
| `snapchat.memories.MemoriesSnapFeedService` | `MemoriesSnapFeed` |
| `snapchat.memories.memdsfacetag.MemoriesFaceTagPreviewService` | `FaceTagOptInPreviewMemories` |
| `snapchat.memories.embedding.MemoriesEmbeddingService` | `UploadSnapEmbeddings` |

**REST-пути Discover/Impala (через gateway):**

```
/df-mixer-prod/up_next                     /df-mixer-prod
/df-spotlight-prod                         /df-user-profile-http/storyaction/hide
/df-user-profile-http/storyaction/subscribe
/df-user-profile-http/userprofiles/get_discover_settings
/df-notification-prod/opt_in
/batch_stories, /batch_story_lookup, /mixed_feed/batch_stories
/highlights, /insights, /activity-feed, /activity-feed-page
```

**Impala (бизнес-аккаунты), `ImpalaHttpInterface`** (24 метода):
`getPublicProfile`, `getPublicProfiles`, `getBusinessProfilesBatch`, `updateBusinessProfile`, `updateBusinessProfileSettings`, `updateBusinessUserSettings`, `updateUserSettings`, `getProfileContent`, `getStoryManifest`, `getStoryManifestForSnapIds`, `getStoryManifestForSnapIds`, `getManagedStoryManifest`, `listManagedPublicProfiles`, `listManagedBusinessProfiles`, `hasPendingRoleInvites`, `getMutedUsers`, `addMutedUser`, `removeMutedUser`, `getHighlights`, `reportHighlight`, `reportHighlightSnap`, `getSavedStoryInsightsForSnapIds`, `getHasSentGift`.
Заголовок-маркер: `snap-pro`.

**Publisher/Stories:** `https://pro-stories.snapchat.com`, `https://premium-stories.snapchat.com`, `https://pro-accounts.snapchat.com`, `https://storyteller.sc-corp.net/rankingPlayground/feed`.

**Comments** (`CommentsHttpInterface`): `getComments`, `postComment`, `deleteComment`, `updateCommentState`, `updateAllCommentsState`, `commentReact`, `getUserComments`, `commentsLookup`.

---

## 6. Snap Map

| Сервис / путь | Описание | Хост |
|---|---|---|
| `snapchat.map.MapStyleService/GetMapStyle` | стиль карты | aws |
| `snapchat.map.SlippyService` | тайлы | `aws.api.snapchat.com` |
| `snapchat.map.valhalla.Valhalla` | маршрутизация/геокодинг | `aws.api.snapchat.com` |
| `snapchat.map.eagle.EagleBackend` | `RemoveAllPlacesVisits` | gateway |
| `snapchat.map.actionmoji.Actionmoji` | `GetUserPickedLocations` | gateway |
| `snapchat.identity.PermissionSettingsMesh` | `UpdatePermissionSettings` | gateway |
| `snapchat.notif.DeviceStateReceiver` | `ReportDeviceState` | gateway |
| `AuraPlaceSearch`, `PlacePickerService`, `PlaceTagsSpotlightService`, `snapchat.search.placeservice.SearchService` | поиск мест | aws / us-east1-aws |
| `snapchat.map.MapStyleService` | `GetMapStyle` | aws |
| `SnapMapHttpInterface` | `rpcGetLatestMapTiles`, `rpcGetLatestTileSet`, `rpcGetMapTiles`, `fetchGeneric`, `postGeneric` | aws |

**REST-пути:**

```
/map/viewport/getInfo                      /map-staging/viewport/getInfo
/map/checkins/rpc/addCheckin               /map/checkins/rpc/getCheckinOptions
/map/status/rpc/getMyStatuses              /map/status/rpc/getStatuses
/map/status/rpc/addViews                   /map/status/rpc/deleteStatus
/rpc/clearLocationHistory
/map/reversegeo/getLocationAddress
/map/orbis/v1/getOrbisStory                /map/orbis/v1/getRankedOrbisStory
/map/placediscovery-prod/rpc/placediscovery/getPlacePivots
/map/placelist/rpc/favorites/{addPlaceToFavorites|getFavoritesList|removePlaceFromFavorites}
/places/getPlacePhotos                     /places/getPlacesProfile
/places/getPlaceComponents                 /places/getPlaceRatingsAndReviews
/maps/place-search/                        /map/search/v1/
/maps  /  map.snapchat.com/data            /3d/render/{id}
/rpc/viewport                              (ingress-us-east1-aws.api.snapchat.com, viewport-prod.mesh.sc-corp.net)
```

`SnapHttpInterface` (легаси-обёртка) содержит готовые адреса:
`https://auth.snapchat.com/snap_token/api/api-gateway`, `https://aws.api.snapchat.com/map/reversegeo/getLocationAddress`.

---

## 7. Commerce, подписки, платежи

| Сервис | Методы | Хост |
|---|---|---|
| `com.snapchat.commerce.AccountInfoService` | `GetAccountInfo`, `AddNewShippingAddress`, `UpdateShippingAddress`, `DeleteShippingAddress`, `UpdateContactDetails` | `gcp.api.snapchat.com:443` |
| `com.snapchat.commerce.OrderService` | `CreateNewCheckout`, `PayCheckout`, `UpdateCheckout`, `AddNewBitmojiProductAsset` | `gcp.api.snapchat.com:443` |
| `com.snapchat.commerce.CommerceApiService` | `GetProductInfo`, `GetStoreInfo`, `GetStoreProducts` | gcp |
| `com.snapchat.showcase.wire.service.ShowcaseGrpcService` | `GetShowcase`, `GetStoreMetadata`, `GetStoresForUser`, `GetItemDetailPage`, `GetItemVariantData`, `GetItemRecommendations`, `GetSizeRecommendations`, `GetCommercePage` | `gcp.api.snapchat.com:443` |
| `snapchat.perception.showcase.screenshop.ScreenshopService` | `Shoppable`, `Showcase`, `ShoppabilityVersion` | gcp |
| `snapchat.payments.commerce.order.OrderService` | `CreateOrder`, `ConfirmOrder`, `UpdateOrder`, `GetOrderHistory` | — |
| `snapchat.payments.payout.PayoutPaymentService` | `GetOnboardingInfo`, `SetOnboardingInfo` | `us-east1-aws.api.snapchat.com` |
| `subscription.shop.SubscriptionShop` | 18 методов (подписки/стreak-restore) | `aws.api.snapchat.com:443` |
| `subscription.streak_restore.StreakRestoreService` | `GetStreakRestoreProduct`, `GetBulkStreakRestoreProduct`, `PurchaseStreakRestore`, `PurchaseBulkStreakRestore`, `ConsumeStreakRestoreWithPromo`, `ConsumeFreeStreakRestore` | gcp |
| `com.snapchat.item_favoriting.ItemFavoritingService` | `AddFavorite`, `RemoveFavorite` | — |
| `com.snapchat.item_views.ItemViewsService` | `ClearViewedItems` | — |
| `com.snapchat.shopping_profile.service.ShoppingProfileService` | `UpsertFitProfile`, `GetFitFinderQuestionnaire`, `DeleteShoppingProfile` | — |
| `impala.creatormonetization.CreatorMonetizationService` | `GetOnboardingProgress`, `AcceptPayoutProgramTerm`, `IsPayoutOnboardingEligible` | — |
| `snap.incentive_campaign.api.IncentiveCampaignGrantService` | `GrantReward` | — |

**Платёжные пути (REST):**

```
/payments-billing/v1/subscriptions
/payments-billing-gke/v1/subscriptions
/payments-api-service/subscription/payment_methods
/payments-api-commerce/payment_methods
/payments-sandbox-commerce/payment_methods
/gateway: /get_braintree_client_token, /get_payment_methods, /save_card, /update_card, /delete_card
```

**Crypto / Web3:**

```
POST https://us-central1-gcp.api.snapchat.com/web3/mobile/get_wallets
POST .../web3/mobile/register_wallet
POST .../web3/mobile/lens_owner
```

**Третьесторонние платёжные API (присутствуют в клиенте):**

| Провайдер | Хосты |
|---|---|
| Braintree | `api.braintreegateway.com`, `api.sandbox.braintreegateway.com` |
| PayPal | `api.paypal.com`, `api.sandbox.paypal.com`, `api.msmaster.qa.paypal.com`, `api-m.paypal.com/v1/tracking/batch/events` |
| Razorpay | `api.razorpay.com/v1/payments/`, `api.razorpay.com/v1/checkout/public`, `cdn.razorpay.com`, `butler.razorpay.com/v1/settings`, `lumberjack.razorpay.com/v1/track`, `lumberjack-metrics.razorpay.com/v1/frontend-metrics` |
| Cardinal (3DS) | `centinelapi.cardinalcommerce.com/V1/`, `centinelapistag.cardinalcommerce.com/V1/`, `cmsdk.cardinalcommerce.com/prod_logs`, `/stag_logs` |
| Amazon (Login with Amazon) | `api.amazon.com`, `api.amazon.co.uk`, `api.amazon.co.jp`, `na.account.amazon.com`, `eu.account.amazon.com`, `apac.account.amazon.com`, sandbox-варианты |
| Hyperwallet (payouts) | `snapchat.hyperwallet.com/hw2web/...` |
| Phantom / Collectibles | `collectibles.snap.com/wallet-connect/phantom`, `phantom.app/ul/browse/` |

---

## 8. Lenses / Lens Explorer / Unlockables

| Сервис | Методы |
|---|---|
| `snapchat.lens.le.LensExplorerService` | `LensExplorer` |
| `snapchat.lens.inlenscreation.InLensCreationService` | `GetCustomizations`, `CreateCustomization`, `DeleteAllCustomizations`, `FavoriteCustomization`, `GetCustomizedLenses`, `GetPromptSections`, `GetNextPromptSections`, `GetTrendingCustomizations`, `GetRandomTrendingCustomization`, `RecordUsedPrompt`, `UnfavoriteCustomization` |
| `snapchat.lens.prompt.LensPromptService` | `GetPrompts`, `SavePrompt` |
| `snapchat.lenses.lensgator.LensGatorService` | `FetchMixerResults` |
| `snapchat.lenses.RemoteApiService` | `GetOAuth2Info`, `PerformApiCall`, `PerformHttpCall`, `PerformTokenExchange`, `RefreshToken` |
| `tryon.Endymion` | `ApplyTryon`, `GetLensMetadataV2`, `GetAllLensMetadataV2`, `GetAvatarList`, `DeleteAvatarList`, `ExtractAvatarAndApplyTryon` |

**REST-пути:**

```
/lens_explorer/serve_categories
/info_card/serve_lens_info_cards
/lens/assets/fetch_device_dependent_asset
/lens/retrieving/lenses_by_ids      /lens/retrieving/ad_preview
/unlocks/add_unlock                 /unlocks/get_unlocks
/unlocks/remove_unlock              /unlocks/unlockable_metadata
/lens/blob/download                 /lens/ad_preview/{id}
/lensinfo.json                      /metainfo.json
/__snap/media/                      (локальный lens-asset-сервер)
```

**GTQ (unlockables) hosts:** `gtq.sct.snap-dev.net`, `gtq-test.sct.snap-dev.net`, `gtq-loadtest.sct.snap-dev.net`, `gtq6.sct.sc-prod.net`, `shadow-dot-gtq.sct.sc-prod.net`, `easylens.snapchat.com`.

**Bitmoji:**

```
https://images.bitmoji.com/3d/render/{pose}-{avatar}-v1{suffix}
https://sdk.bitmoji.com/render/panel/{pose}-{avatar}-v1{suffix}
/bm-preview/v3/avatar
/oauth2/sc/auth | /oauth2/sc/approval | /oauth2/sc/denial
/bitmoji/avatar_builder  /bitmoji/try_on  /bitmoji/fashion/drop  /bitmoji/fashion/snapshot
```

---

## 9. AI / Cameos / VoiceML

| Сервис | Методы | Хост |
|---|---|---|
| `snapchat.cameos.minerva.MinervaService` | `GenerateCaption`, `GenerateAIFont`, `GenerateAISong`, `GenerateEnhancedMediaFromPrompt`, `GetSuggestedAIFonts`, `ProcessMedia` | `gcp.api.snapchat.com:443` |
| `snapchat.cameos.minerva.RemixStickerService` | `Remix`, `ListStyles` | gcp |
| `snapchat.cameos.genai.dreams.Service` | — | `gcp.api.snapchat.com` |
| `snapchat.cameos.generative_backgrounds.GenerativeBackgroundsService` | `GetSuggestedPrompts`, `Generate8GenerativeBackgroundsService`, `GetGeneratedImagesHistory8GenerativeBackgroundsService`, `GetSuggestedPrompts8GenerativeBackgroundsService` | — |
| `snapchat.finetuning_service.FinetuningService` | `StreamGenerateResults` | — |
| `voiceml.asr.VoiceMLASR` | `RecognizeV2`, `StreamingRecognizeV2` | — |
| `voiceml.qna.VoiceMLQNA` | `Answers` | — |
| `voiceml.tts.TTS` | `Synthesize`, `SynthesizeBolt` | — |
| `merlin.toolbox.MerlinToolboxService` | `TranscriptVoiceNoteForChat` | — |
| `snapchat.snapindex.clientservice.SnapIndexClientService` | `GenerateIndex` | — |
| `snapchat.aura.api.AuraService` | `SyncMyAstrology`, `SyncFriendAstrology` | — |

---

## 10. Медиа, контент, загрузка

| Сервис | Методы |
|---|---|
| `snapchat.content.v2.MediaDeliveryService` | `getClientUploadLocations`, `getUploadLocationsByKey`, `getOverwriteLocation` |
| `snapchat.content.v2.MediaOriginService` | `refreshContentReferences` |
| `snapchat.cdp.cof.CircumstancesService` | `targetingQuery`, `getPinnedTargetingProperties`, `pinTargetingProperties`, `unpinTargetingProperties` |
| `com.snapchat.circumstances.cms.CircumstancesCmsService` | `GetConfig`, `GetConfigsByConfigIntIds` |
| `com.snapchat.circumstances.ab.CmsAbService` | `GetTargetingPropertyInfo` |
| `com.snapchat.deltaforce.external.DeltaForce` | `DeltaSync`, `ConditionalPut`, `Update` (синхронизация состояния) |

**Галерея Memories (`/gallery/...`):**
`add_assets`, `add_collections`, `add_snaps`, `get_collections`, `get_entries`, `get_snaps`, `get_tags`, `smart_upload`, `upload_detections`, `upload_tags`, `update_entries`, `delete_entries`, `create_share_link`, `delete_share_link`, `v2/sync`, `v2/update_entries`.

**CDN-хосты доставки контента:**

| Хост | Паттерн |
|---|---|
| `cf-st.sc-cdn.net` | `/d/{id}?bo={base64}&uc={n}` — snaps/медиа; `/aps/bolt/{base64-url}`, `/3d/render/`, `/bhpc/cof/`, `/bhpc/cof/ping`, `/bhpc/cf/recovery/android/` |
| `bolt-gcdn.sc-cdn.net` | `/3/{id}[.zip]?bo=...&uc=...` — lens/asset bundles; `/sc-bolt-nm-prod/network_mapping.bin`; `bolt-http/resolve`, `bolt-http/get-network-regulation-policy` |
| `gcs.sc-cdn.net` | `/sticker-packs-sc` |
| `lens-storage.storage.googleapis.com` | `/zip/{uuid}`, `/png/{uuid}`, `/asset/zip/{uuid}` |
| `geofilter.storage.googleapis.com` | geo-filter assets |
| `community-lens.storage.googleapis.com`, `snapchat-commerce-public-readable.storage.googleapis.com`, `snaplab-rnd.storage.googleapis.com` | прочие assets |
| `i.snapchat.com`, `s.sc-cdn.net`, `goog.sc-cdn.net`, `gcdn-st.sc-cdn.net`, `aw.sc-cdn.net`, `perception.sc-cdn.net` | изображение/перцепция |
| `cloudflare.sc-cdn.net`, `g-test[1-4].sc-cdn.net` | QUIC host-whitelist / тест |

---

## 11. Реклама (Snap Ads)

**Ad-server хосты (enum `defpackage/wl0`):**

| Enum | URL |
|---|---|
| `STAGING` | `https://adserver.staging.snapads.com` |
| `USC` | `https://usc.adserver.snapads.com` |
| `USE` | `https://use.adserver.snapads.com` |
| `EUW` | `https://euw.adserver.snapads.com` |
| `ASE` | `https://ase.adserver.snapads.com` |
| `SHADOW` | `https://staging-us-central1-gcp.api.snapchat.com/adserver` |

**Эндпоинты:**

```
POST https://adserver.snapads.com/v1/register          (регистрация клиента)
POST https://usc.adserver.snapads.com/v2/init
POST https://usc.adserver.snapads.com/v2/batch_track
GET  https://us-central1-gcp.api.snapchat.com/adserver/v3/get
POST https://us-central1-gcp.api.snapchat.com/adtracker/v2/track
GET  https://europe-west1-gcp.api.snapchat.com/ad_delivery_insights/get_serve_description
GET  https://adsapi.snapchat.com/v1/creatives/{id}/snapcodemetadata_v2
GET  https://us-central1-gcp.api.snapchat.com/prod/ad/init/v1
GET  https://us-central1-gcp.api.snapchat.com/prod/ad/get_ad_topics_preference/v1
POST https://us-central1-gcp.api.snapchat.com/prod/ad/update_ad_topics_preference/v1
POST https://gcp.api.snapchat.com/prod/ad/targeting_proxy/v1
GET  https://gcp.api.snapchat.com/shadow/ad/init/v1
GET  https://gcp.api.snapchat.com/ads/s2r/
GET  https://storage.googleapis.com/ad_webview_prefetch_links/
GET  https://www.google.com/afs/ads  (Google AdSense webview)
GET  https://pagead2.googlesyndication.com/pagead/gen_204?id=gmob-apps
```

**Ad-pixel:** `https://tr.snapchat.com/p` (`PixelApiHttpInterface`, 5 методов), `tr.snapchat.com/cm/si`, `tr.snapchat.com/v2/wv`.

**Ads-сервисы (gRPC):** `com.snapchat.ads.notification.ProfileNotificationCRUDService` (`ListActivityNotifications`, `GetActivityNotificationById`, `ListActivityNotificationCount`, `UpdateActivityNotificationsByIds`), `snapchat.acquisitionplatform.ApAttributionService` (`GetAcquisitionPlatformBillboardFeedPrompts`), `snapchat.billboard.services.api.RankingService` (`GetRanking`).

`AdRequestHttpInterface`: `issueGetRequest`, `issuePixelPostRequest`, `issueProtoRequest`.

---

## 12. Телеметрия, логирование, диагностика

| Назначение | URL |
|---|---|
| Analytics (основной) | `https://app-analytics-v2.snapchat.com/analytics/bz`, `/analytics/bz2`, `/analytics/bz3` |
| Analytics (dev) | `https://app-analytics-dev.snapchat.com/analytics/bz` |
| Batch events | `POST https://us-central1-gcp.api.snapchat.com/events_batch` |
| Streaming collector | `https://gcp.api.snapchat.com/streaming-collector/collect` |
| Network ping | `https://aws.api.snapchat.com/bq/network_ping`, `https://us-east4-gcp.api.snapchat.com/bq/network_ping` |
| COF (circumstances) | `https://cf-st.sc-cdn.net/bhpc/cof/`, `/bhpc/cof/ping`, `/bhpc/cf/recovery/android/`, `/bhpc/cof-cdn-configs-framework/` |
| Crash reports (SnapAir) | `/snapair/noauth/getSignedUrl`, `/snapair/noauth/getTraceUploadUrl`, `/c2r/create_protobuf` |
| Profiling trace | `ProfilingTraceHttpInterface.getTraceUploadUrl` |
| Shake2report | `/snapair/noauth/getSignedUrl` |
| Graphene metrics | `GrapheneHttpInterface.emitMetricFrame` |
| Instant logging (ranking) | `InstantLoggerHttpInterface` |
| Google Analytics | `https://www.google-analytics.com/analytics.js`, `sc-static.net/scevent.min.js` |
| Firebase | `firebaseinstallations.googleapis.com/v1/` |
| Manhattan (device telemetry) | `manhattan.Manhattan/{HostShellRequest,NordicShellRequest,QcomShellRequest,StartTelemetryEventListener,StopTelemetryEventListener}` |

---

## 13. Прочие сервисы

| Домен | Сервис / путь |
|---|---|
| **Games** | `games.services.Api/{ReadStorage,WriteStorage,ListStorage,DeleteStorage,Rpc}`, `games.services.Realtime/Stream`, `games.services.TurnBasedV2Service/GetTurnState`, `games.auth.Auth/{GetCanvasToken,GetOIDCToken}`, `games.auth.CameraKit/GetGameCanvasToken`, `games.api.geostorage` → `gcp.api.snapchat.com/games.api.geostorage/games.services.GeoStorage/{ReadGeoData,BatchReadGeoData,BatchWriteGeoData,WriteGeoData,QueryGeoData,DeleteGeoData,ReadPlayerGeoData}` |
| **Music** | `snapchat.music.music_service.MusicService/{GetMusicTrack,GetMusicTrackLyrics,GetPickerLayout,GetPickerLayoutPageSection,GetTrendingChart,CheckIsAvailable,Transcribe}` — в строковом пуле дополнительно встречаются `GetMusicTracks`, `GetMusicTracksByExternalID`, `GetSimilarStoriesBySound`, `GetUserNowPlaying`, `GetFriendsNowPlaying`, `SaveTrackToUserLibrary`, `SaveExternalMusicAuth`, `RevokeExternalMusicAuth`, `IsExternalMusicAuthorized`, `GetUserPermissions`, `SaveUserPermissions`; `music-cms.mesh.sc-corp.net/media/v1/track_audio/{id}` |
| **Calendar / Kronos** | `kronospublic.snap.mobile.MobileClientService/{CreateEvent,UpdateEvent,DeleteEvent,GetEvent,ListEvents,ListParticipants,GetProfileCalendarId,CreateProfileCalendar,ListSharedEventsWithPrincipal,BatchGetEvents}` |
| **Polls** | `snapchat.polls.PollService/{CreatePoll,GetPoll,Vote}` |
| **Spectacles** | `com.snap.spectacles.ota.SpectaclesOtaService/GetVersionSet`, `/loq/get_laguna_devices`, `/loq/update_laguna_device`, `/res_downloader/proxy` |
| **Notifications** | `snapchat.notification.PushNotificationService/{AckNotification,GetUndisplayedNotifications}`, `snapchat.notification.notificationdata.PushNotificationDataRegistryService/{RegisterDevice,UpdateNotificationSetting}` |
| **Account settings** | `snapchat.activation.api.{UpdateBirthdateService,ChangeUsernameService,SuggestUsernameService,AccountEmailService,AuthStatusPersistenceService}`, `snapchat.telephony.api.PhoneEnrollmentService/{ConfirmPhoneNumber,SetPhoneNumber,ReportPhoneVerifyExit}`, `snapchat.cdp.cof.CircumstancesService/targetingQuery` |
| **Search/Spotlight** | `snapchat.search.sendtoranking.SendToRankingService/{GetSuggestions,GetCandidateFeatures,GetCandidateFeaturesByContext}`, `snapchat.creativetools.search.SearchService/Search`, `search.sc-jpl.com/rpc/searchservice`, `/rpc/lensservice` |
| **Charms** | `CharmsHttpInterface` → `/charms/`, `/charms-staging/` (`hide`, `syncOnce`, `view`) на `us-central1-gcp.api.snapchat.com` |
| **Snap Map (расширенно)** | `snapchat.valis.Valis/{Communicate,GetFriendClusters,SendClientUpdate,StreamClientUpdate}`, `snapchat.valis.ValisPreferences/{ShareLocation,MuteFriend,UnmuteFriend,GetMutedFriends,SetLocationSharingPreferences,GetLocationSharingPreferences,CanRequestLocation,GetLocRequestStatus,LocRequestFeedback}`, `snapchat.map.pins.Pins/{GetPins,SavePin,DeletePin,CheckPinTitle}`, `snapchat.map.garfield.place.Places/GetData`, `snapchat.map.garfield.playlist.Playlist/GetPlaylist`, `snapchat.map.garfield.tiles.Tiles/GetBatchTile`, `snapchat.map.garfield.tray.Tray/GetItems`, `snapchat.map.locationcontext.LocationContext/{GetLocationContext,GetFriendsIcons,GetGroupLocationContext}`, `snapchat.map.mapsearchproxy.MapSearchProxy/{Search,AutoComplete}`, `snapchat.map.peliasproxy.PeliasProxy/{PlaceSearch,ReverseGeocode}`, `snapchat.map.slippy.Slippy/{GetLocationPreferencesReminder,GetShouldPerformAction,UpdateReaction}`, `snapchat.map.status.MapStatusServiceExternal/DeleteUserTravelStatuses`, `snapchat.map.placealerts.friends.FriendsPlaceAlerts` (9 методов), `snapchat.map.placealerts.familycenter.FamilyCenterPlaceAlerts/{Save,GetParentView,GetChildView,Delete}`, `snapchat.map.contentfiltering.MapContentFilter/ReportPlaceSnap`, `snapchat.maps.device.MapDevice/{IsPrimary,SetPrimary}`, `snapchat.maps.footsteps.Footsteps/{ClearFootsteps,StreamMemories}`, `snapchat.map.valhalla.Valhalla/GetRoute`, `snapchat.notif.DeviceStateReceiver/ReportDeviceState` |
| **Bitmoji** | `snapchat.bitmoji.accounts.v1.Accounts/UnlinkAccount`, `snapchat.bitmoji.avatar.v1.Avatar/GetBasicAvatarData`, `snapchat.bitmoji.fashion.v1.Fashion/{GetDrop,GetOutfit,PurchaseIAPItem}`, `snapchat.bitmoji.fashion.v2.FashionV2/PurchaseIAPItemV2`, `snapchat.bitmoji.profile.v1.SnapchatProfile/{Update2dSelfie,Update3dProfile}` |
| **Talk / Group calls** | `snapchat.talk.Mars/{ConversationTransition,GetStreamer,SendTalkPushNotification,UnsubscribeLiveCallUpdates}` |
| **Lists / Invite / Social SMS** | `snapchat.lists.api.Lists/{CreateLists,FetchLists,UpdateLists,DeleteLists,CreateListStory}`, `snapchat.invite.api.Invite/{CreateInvite,FetchInvite,JoinInvite,DeleteInvitesForResource,CreateDeeplinkWithInvite}`, `socialsms.SocialSms/{CreateSocialLink,UpdateLink,DeleteSocialLink,GetLinkData,SendSocialSms}` |
| **URL preview / reputation** | `url_preview.UrlPreviewService/GetPreview`, `url_reputation.UrlReputationService/{GetReputation,ReportSender}` |
| **Media links** | `medialink.MediaLinkService/{GetMediaLinkV,DeleteMediaLink,ListMediaLinksForUser}` |
| **Crystals / payouts** | `tokens.crystalhub.CrystalHub/{GetActivity,GetCrystalActivitySummary,StartCashout}` |
| **Activity center / countdowns** | `activity_center.countdowns.Countdowns/{GetCountdowns,GetSharedCountdowns,GetClosestUpcomingCountdown}`, `snapchat.lens.activitycenter.ActivityCenter/{GetLensNotifications,HideNotifications}`, `snapchat.lens.activitycenter.ActivityCenterBadgeStatus/ClearBadgeStatus` |
| **Premium Stories** | `snapchat.premiumstories.PremiumStories/{GetStory,GetPlaybackStory}` |
| **Friending (server)** | `snapchat.friending.server.ContactBook/FullSyncContactBookUpload`, `snapchat.friending.server.FriendRequests/IncomingFriendSync`, `snapchat.friending.server.RecentlyActive/UserRecentlyActive` |
| **Perception / ASR** | `snapchat.perception.asr.AutomatedSpeechRecognition/TranscribeStream` |
| **Games (доп.)** | `games.leaderboards.ClientLeaderboards/{GetClientLeaderboardV2,GetLeaderboardTopScores,ClientSubmitScore,ListFriendLeaderboardEntries,GetOptInStatus,SetOptInStatus,SendLeaderboardNotifications}`, `games.lensmanagement.LensDataManagement/{ListLensesUsed,RecordLensUsage,DeleteLensesData,DeleteAllLensesData}` |
| **Cameos genAI identity** | `snapchat.cameos.genai.identity.Service/{Upload,GetAll,DeleteAll,InviteFriend}`, `snapchat.cameos.genai.dreams.Service/Generate` |
| **Postable content** | `ranking.storymanagement.PostableContentDestinations/GetPostableContentDestinations` |
| **Boost** | `BoostHttpInterface` → `createBoostAction`, `createBoostActionV2`, `deleteBoostAction`, `deleteBoostActionV2` |
| **Context cards** | `ContextCardsHttpInterface` → `rpcGetContextCards`, `rpcGetSpotlightData`, `rpcV2CtaData`, `rpcV2Trigger` |
| **Weather** | `GET https://aws.api.snapchat.com/weather/v1/currentConditionAndForecast` |
| **Vendor** | `https://aws.api.snapchat.com/olympus/prop` |
| **Gallery/redirect** | `https://aws.api.snapchat.com/gallery/redirect`, `/manifest/getMapSnap` |
| **Web page speed** | `https://www.googleapis.com/pagespeedonline/v5/runPagespeed` |

---

## 14. Заголовки запросов

| Заголовок | Назначение |
|---|---|
| `__xsc_local__snap_token` | внутренний маркер snap-токена (201 упоминание в интерфейсах) |
| `__xsc_local__oauth2_token` | oauth2-токен для сторонних интеграций |
| `X-Snap-Access-Token` | access token (Boost, legacy) |
| `X-Snap-Route-Tag` | тег маршрутизации (`postable`, и др.) |
| `X-Snap-Mem-DS-Route-Tag` | route tag memories/MemDS |
| `X-Snap-MLS-Route-Tag` | route tag MLS |
| `X-Snapchat-Personal-Version` | персональная версия профиля |
| `X-Snapchat-Uuid` | клиентский UUID |
| `snap-pro` | бизнес-аккаунт (Impala) |
| `X-Snap-Advertising-Id` | рекламный ID |
| `X-Snap-AdServer-URL` | URL ad-сервера |
| `X-Snap-Map-Session-Payload` | сессия Snap Map |
| `X-Snap-Viewport-Ce...` | центр viewport карты |
| `X-Snap-Charms-Debug` | debug charms |
| `X-Lens-Id` | ID lens |
| `X-SC-Module` | Valdi-модуль |
| `X-Blizzard-Upload-Timestamp`, `X-Spectrum-Upload-Timestamp` | таймстемпы загрузки медиа |
| `X-Time-Zone` | тайм-зона |
| `X-GeofilterResponse-Deprecate` | флаг deprecated geofilter |
| `Blizzard-Config-Version` | версия конфига Blizzard |
| `X-Memories-Mock-Large-Media-Size` | тестовый размер медиа |
| `User-Agent` | `Snapchat/{version} ({platform}; {os} {build}; gzip)` |
| `Accept-Encoding` | `gzip` |

---

## 15. Внешние (неснапчатовские) API, вызываемые клиентом

| Сервис | Хост |
|---|---|
| Spotify | `open.spotify.com`, `accounts.spotify.com/api/token`, `spotify.link` |
| Giphy | `media.giphy.com`, `snapchat.media.giphy.com` |
| Google Maps / Places | `www.google.com/maps`, `maps.googleapis.com`, `www.bing.com/maps`, `to.4sq.com` |
| Mapbox | `api.mapbox.com`, `snap.api.mapbox.com`, `www.mapbox.com/telemetry/` |
| DoH (DNS-over-HTTPS) | `dns.google`, `dns.quad9.net`, `chrome.cloudflare-dns.com`, `doh.opendns.com`, `public.dns.iij.jp`, `dns.sb`, `odvr.nic.cz` и др. |
| Amazon Shopping / Deep links | `www.amazon.com`, `www.amazon.co.uk`, `web.shop-external.amazon`, `www.instacart.com`, `www.target.com`, `www.walmart.com`, `www.nike.com`, `www.temu.com`, `www.doordash.com`, `www.expedia.com`, `www.priceline.com` |
| Saturn (video call) | `get.saturn.live`, `www.joinsaturn.com`, `play.google.com/store/apps/details?id=com.joinsaturn.android1` |
| WhatsApp share | `api.whatsapp.com/send?phone=` |
| YouTube | `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`, `www.youtube-nocookie.com` |
| Zendesk/Support | `support.snapchat.com`, `help.snapchat.com`, `support.spectacles.com`, `support.pixy.com` |
| Play Integrity | `play.google.com`, `www.googleapis.com` |

---

## 16. Proto-namespace'ы (полезно для построения запросов)

В клиенте присутствуют ссылки на `.proto`-схемы внутреннего репозитория `github.sc-corp.net/Snapchat/pb_schema` / `pb_messaging`:

```
ads/adsapi/rpc/*.proto
bitmoji/builder/v1/*.proto
ranking/serving/jaguar/feed/*.proto
showcase/request/get_stores_for_user_request.proto
content/asset.proto
abuse/support/in_app_warning.proto
memories/memories_featured_stories.proto
snapdoc/sponsor.proto
messages/conversations.proto
feed/feed.proto
```

Это означает, что тела большинства RPC-запросов — **protobuf**, а не JSON.

---

## 17. Как воспроизвести анализ

```powershell
# 1. Распаковка APK
python -c "import zipfile; zipfile.ZipFile(r'D:\direct\snapchat\snapchat-14.33.1.0-5play.apk').extractall(r'C:\Users\direct808\AppData\Local\Temp\opencode\apk')"

# 2. Полная декомпиляция
& d:\direct\snapchat\tools\jadx\bin\jadx.bat -e -d C:\Users\direct808\AppData\Local\Temp\opencode\jdx `
  D:\direct\snapchat\snapchat-14.33.1.0-5play.apk

# 3. Разбор Zstandard-модулей Valdi
python -c "
import zipfile, zstandard, os
z=zipfile.ZipFile(r'D:\direct\snapchat\snapchat-14.33.1.0-5play.apk')
d=zstandard.ZstdDecompressor()
for n in z.namelist():
    if n.endswith('.valdimodule'):
        print(n, len(d.decompress(z.read(n))))
"

# 4. Извлечение RPC-путей из нативного клиента
python -c "
import re
s=open(r'C:\Users\direct808\AppData\Local\Temp\opencode\apk\lib\arm64-v8a\libclient.so','rb').read()
print(sorted(set(x.decode() for x in re.findall(rb'/[A-Za-z0-9_.]{3,60}/[A-Za-z0-9_]{3,60}', s))))
"
```

Ключевые «якоря» для поиска в коде:

| Что искать | Где |
|---|---|
| `rmf("Service", "host:443")` | привязка сервиса к хосту |
| `fcf.g(...)`, `bpn.q(...)` | создание gRPC-клиента |
| `snap_token/api` | gateway-вызовы |
| `*HttpInterface` | REST-методы и заголовки |
| `new String[]{"/.../"}` | RPC path prefix |
| `Tweaks`, `BuildConfig`, `uu7.w(...)` | конфигурация endpoint'ов |
| `enum ...("https://...")` | списки хостов (prod/staging) |

---

## 18. Ограничения

1. **Имена в декомпилированном коде обфусцированы** (`a8l`, `yrv0`, `defpackage`) — для полного картирования сервисов нужны `.proto`-файлы, которых в APK нет.
2. **DEX-заголовки выглядят «перемешанными»** (`header_size` ≈ 4 222 936 770, несовпадение checksum) — jadx парсит их корректно, поэтому строковый анализ не нужен как основной.
3. Часть путей **собирается динамически** из tweak-конфигурации (`ANDROID_API_GATEWAY_PROD_ENDPOINT`, `ARROYO_*`), поэтому точный хост можно получить только в рантайме.
4. `cf-st.sc-cdn.net/d/...` со `bo=`/`uc=` — это **кешированные тестовые данные**, а не универсальный API.
5. Реальные HTTP-глаголы в коде задаются таблицами (`GET/PUT/DELETE`) в обёртках; в `snapchat_api.csv` они не раскрыты — для точного метода нужно читать конкретный `*HttpInterface` и его call-site.
