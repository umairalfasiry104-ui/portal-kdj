# KDJ — Setup WhatsApp Business Cloud API Follow-up

**Related CR/CIR:** KDJ-CR-2026-12-05-FU-CLOUD-01
**Status:** Prepared; Meta account owner action still required
**Graph API:** v27.0
**Callback:** https://bot.kuliahdijordan.com/webhooks/meta/whatsapp

## 1. Channel architecture

- WhatsApp Web.js remains the existing Bot channel for normal conversations and OTP.
- Automated H+1/H+3/H+7 follow-up uses a dedicated WhatsApp Business Cloud API sender number.
- The two senders are intentionally separate. Do not connect the Cloud API phone number to the existing WhatsApp Web.js LocalAuth session.
- Replies to the Cloud API sender are processed by the signed Meta webhook, stop the sequence, mark the lead for Admin Human, and appear in Admin Portal.

## 2. Meta assets required

The KDJ Business Manager / Meta Developer account owner needs to create or select:

1. A Meta App with the WhatsApp product/use case enabled.
2. A WhatsApp Business Account (WABA).
3. A dedicated business phone number and its Phone Number ID.
4. A System User access token with whatsapp_business_messaging and whatsapp_business_management permissions.
5. The Meta App Secret.
6. A private Webhook Verify Token chosen by KDJ (random high-entropy value).
7. A verified business sender / display name according to Meta's account requirements.

Do not paste access tokens, App Secret, or Webhook Verify Token into GitHub, this document, or the chat. Enter them directly in /etc/kdj-wa-bot.env on the VPS.

## 3. Callback setup

In Meta Developer App → WhatsApp → Configuration / Webhooks:

- Callback URL: https://bot.kuliahdijordan.com/webhooks/meta/whatsapp
- Verify Token: exact value entered as META_WA_WEBHOOK_VERIFY_TOKEN
- Subscribe to the messages webhook field.
- Complete Meta's GET challenge verification. The endpoint returns the challenge only when hub.verify_token matches.
- Send a signed POST test. The service verifies X-Hub-Signature-256 against the raw request body and META_WA_APP_SECRET.
- Subscribe the WABA to the app so message webhooks are delivered.

Do not mark webhook verification complete until Meta reports the callback as verified and an actual signed test is accepted by the Bot.

## 4. WhatsApp message templates

Create three templates in WhatsApp Manager. All are static body-only templates (no variables), language Indonesian / code id, category MARKETING. The follow-up is a lead-nurture message inviting a prospect to continue an education inquiry; it is not an order, payment, appointment, or account transaction update. Submit it under the category Meta assigns as appropriate; if Meta reclassifies it, record the approved category.

### H+1

- Name: kdj_fu_h1
- Category requested: MARKETING
- Language: id
- Body:

> Halo Kak, Minje dari Kuliah di Jordan (KDJ) di sini. Kami menindaklanjuti pertanyaan Kakak sebelumnya tentang kuliah di Yordania. Apakah Kakak masih ingin dibantu mendapatkan informasi? Balas pesan ini, ya. Jika tidak ingin menerima tindak lanjut WhatsApp lagi, balas STOP.

### H+3

- Name: kdj_fu_h3
- Category requested: MARKETING
- Language: id
- Body:

> Halo Kak, kami ingin memastikan apakah informasi yang Kakak butuhkan tentang kuliah di Yordania sudah cukup jelas. Bila masih ada yang ingin ditanyakan, balas pesan ini agar tim KDJ bisa membantu. Untuk menghentikan tindak lanjut WhatsApp, balas STOP.

### H+7

- Name: kdj_fu_h7
- Category requested: MARKETING
- Language: id
- Body:

> Halo Kak, ini tindak lanjut terakhir dari KDJ terkait pertanyaan Kakak tentang kuliah di Yordania. Jika Kakak masih ingin konsultasi, silakan balas pesan ini. Setelah pesan ini, kami tidak akan mengirim tindak lanjut dalam rangkaian ini. Kakak tetap bisa menghentikannya kapan saja dengan membalas STOP.

**Important:** The names and language must exactly match the names configured in VPS env. All three templates must have status APPROVED before the release gate can be opened. A template can be rejected, paused, or reclassified by Meta; never assume submission means approval.

## 5. Runtime environment on VPS

File: /etc/kdj-wa-bot.env (root-owned, mode 0600)

- KDJ_FOLLOWUP_CLOUD_API_ENABLED=false
- META_WA_ACCESS_TOKEN=(secret from Meta System User)
- META_WA_PHONE_NUMBER_ID=(dedicated sender Phone Number ID)
- META_WA_GRAPH_API_VERSION=v27.0
- META_WA_APP_SECRET=(Meta App Secret)
- META_WA_WEBHOOK_VERIFY_TOKEN=(private random verify token)
- META_WA_TEMPLATE_LANGUAGE=id
- META_WA_TEMPLATE_H1=kdj_fu_h1
- META_WA_TEMPLATE_H3=kdj_fu_h3
- META_WA_TEMPLATE_H7=kdj_fu_h7

Keep KDJ_FOLLOWUP_CLOUD_API_ENABLED=false while credentials, webhook, and templates are being prepared. Set it to true only after the following validation is ready. Restart kdj-wa-bot.service after changing the environment.

Graph API v27.0 is the current release as of December 5, 2026. Do not downgrade the configured version to an older sample version.

## 6. Pre-release verification

Before Super Admin opens the Portal release gate:

- All required Meta runtime variables are present and valid.
- Cloud API sender Phone Number ID is the dedicated sender configured in Meta.
- Meta GET callback verification succeeded.
- Signed webhook POST succeeded and inbound STOP + normal reply have been verified on a consenting test number.
- All three templates are APPROVED, with exact names and language id.
- A test send to a number that explicitly opted in was accepted by Meta and returned a wamid provider message ID.
- The webhook receives a reply; it stops future steps and places the lead in HUMAN handling.
- UNKNOWN is never automatically resent.
- Worker heartbeat is fresh and exactly matches the sender/template approval in the database.
- Only then may the Super Admin submit approval metadata and explicitly open the release gate.

## 7. Pilot guardrails

- Only contacts with recorded KDJ-WA-FU-2.0 consent.
- H+1 / H+3 / H+7; maximum three messages for a sequence.
- Monday–Friday, 09:00–17:00 Asia/Jakarta.
- Maximum 10 send attempts per day, globally.
- Any inbound reply stops the sequence and routes the conversation to Admin Human.
- STOP/opt-out withdraws consent.
- Pilot monitoring must review SENT, FAILED, UNKNOWN, webhook reply, and opt-out event records.
- Keep an Admin available to handle replies during the pilot.

## 8. Rollback

1. Super Admin blocks the FU release gate from Admin Portal.
2. Set KDJ_FOLLOWUP_CLOUD_API_ENABLED=false on VPS.
3. Restart kdj-wa-bot.service.
4. Confirm health reports WhatsApp READY, database gate is false/BLOCKED, and no new job is claimed.
5. Preserve sent-job history and audit trail. Do not delete uncertain deliveries.
