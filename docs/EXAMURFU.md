# ExamUrFU intake

Use the examurfu profile on the support host. Create a restricted support group with an outgoing email channel, a dedicated API agent with ticket.agent and create/read/change permission for that group. Put EXAMURFU_ZAMMAD_TOKEN and EXAMURFU_GROUP_ID in the private support .env. Set ZAMMAD_URL to the existing internal Zammad base URL. Never embed credentials in the client.

```bash
node --test bridges/examurfu/server.test.mjs
docker compose --profile examurfu config -q
docker compose --profile examurfu up -d examurfu-bridge
docker compose exec examurfu-bridge node -e "fetch('http://127.0.0.1:8080/health').then(r=>console.log(r.status))"
```

Keep service.yml domain-only. The deployed platform cannot parse type path. Preserve the existing VK handler. For manually managed Caddy, add this exact matcher in the existing help.openedu.urfu.ru site before the catch-all handler, preserving the request path.

```caddyfile
handle /bridges/examurfu/tickets {
    reverse_proxy support-examurfu-bridge:8080
}
```

Start only examurfu-bridge with --no-deps. Do not restart the whole stack. Validate the edge config and reload it through the existing deployment process. Enforce per-IP limits at the edge. For standalone nginx use the following configuration instead. For host-level nginx publish 127.0.0.1:18080:8080 on the bridge and use http://127.0.0.1:18080 in proxy_pass.

Recreate the service after updating the mounted module. The health endpoint checks the process only. Keep port 8080 private. Example for nginx attached to platform_network, with the zone declared in http and the location inside the help.openedu.urfu.ru TLS server. Use the actual client IP when behind a trusted proxy. Tune for shared campus addresses.

```nginx
limit_req_zone $binary_remote_addr zone=exam_help:10m rate=5r/m;

location = /bridges/examurfu/tickets {
    limit_except POST { deny all; }
    limit_req zone=exam_help burst=5 nodelay;
    limit_req_status 429;
    client_max_body_size 18m;
    proxy_read_timeout 30s;
    proxy_pass http://support-examurfu-bridge:8080;
}
```

Validate nginx configuration and reload after starting the container. A POST of {} with Content-Type application/json must return 400 without creating a ticket. Test a real submission in staging before releasing clients. Verify the number, incoming email attachments and outbound email delivery. No social webhook or trigger is needed. Exclude this group from generic automatic email and forwarding rules.

## Zammad setup and acceptance

1. Enable the REST API token access under System > API. Issue a token for the dedicated agent with ticket.agent. Remove the obsolete EXAMURFU_CUSTOMER_ID.
2. Connect the support mailbox under Channels > Email. Test outgoing SMTP and incoming mail. Select that email as the sending address under Manage > Groups for the group identified by EXAMURFU_GROUP_ID. Give operators permission to reply.
3. POST /api/v1/tickets uses customer_id guess:<email> for native lookup or creation. The description becomes a public Customer email article. The address is self-reported. Do not treat it as verified identity. Review organization sharing and auto-response rules before launch.
4. The single POST creates the ticket with article.attachments. The bridge reads /api/v1/ticket_articles/by_ticket/{id} and checks filenames and byte lengths on the first public customer email. Give the API agent read access. Look for email_files confirmed. A failed check still returns 201 with the existing ticket number and AttachmentsSaved=false. Inspect the ticket before retrying. No separate note is created. Existing tickets retain their previous visibility.
5. In staging submit twice with a fresh test address. Verify the same customer on both tickets, then test an existing address. Use a public email reply to the customer, verify the prefilled To, send, check delivery and threading. Internal notes do not send mail. No extra webhook is required. Existing technical-customer tickets need reassignment.

The public endpoint accepts untrusted input. Global limits are six in flight and 60 requests per minute per process. Screenshot checks cover size and magic bytes only. Scan attachments before opening them. Do not log request bodies. A timeout after creation can leave a ticket even if the client did not receive its number. Check for duplicates before retrying. To roll back remove the public route first and stop the examurfu-bridge service.

## Recovery after a platform Caddy regeneration

The generated support_help_openedu_urfu_ru.caddy can lose manual overrides. For a site with a bare reverse_proxy fallback, insert these directives immediately before it, in the same site block. Use this instead of a separate handle block.

```caddyfile
    reverse_proxy /bridges/vk/callback support-vk-bridge:8080
    reverse_proxy /bridges/vk/health support-vk-bridge:8080
    reverse_proxy /bridges/examurfu/tickets support-examurfu-bridge:8080
```

Preserve the full request paths. Keep the internal Zammad outbound webhook private. Back up outside conf.d, validate the entire active Caddyfile and reload gracefully. Confirm VK callback delivery and an HTTP 400 for empty ExamUrFU JSON. Persist this in the platform generator or a supported per-site import and test a regeneration. Changes in this repository alone cannot persist an external generated file.

## Incoming email for one-click replies

Set EXAMURFU_SUPPORT_EMAIL to the outgoing address assigned to the ticket group (default courses.openedu@urfu.ru). Recreate only the bridge with docker compose --profile examurfu up -d --no-deps --force-recreate examurfu-bridge. No Caddy or desktop changes are required for email routing.

New tickets use email / Customer, with the supplied address in From and Reply-To. The address is self-declared, not authenticated by inbound SMTP. Only the server chooses To. Files are visible to anyone allowed to read the customer article. Review customer organization sharing, verify the reply address and exclude sensitive content from screenshots. Check automatic reply triggers before rollout. Existing web articles stay unchanged. Test with a controlled mailbox, click Reply on the first article and verify To, outgoing From, delivery and threading. If Reply is missing, verify the group email channel, operator permissions and that the operator is distinct from the ticket customer.

## ZIP rollout

Deploy the bridge before upgrading clients. Updated agents send a base64 Archive containing session.log and diagnostics.txt in ExamUrFU-diagnostics.zip. A selected screenshot remains a separate image. The bridge checks the expected Go ZIP layout and declared sizes without extracting content. Treat archives as untrusted. Legacy clients retain separate log support. Do not retry an uncertain submission automatically.

Allow 18 MiB HTTP requests at the edge for an 8 MiB ZIP and optional 5 MiB screenshot after base64 encoding. Check Zammad attachment policy. Verify archive_bytes and email_files confirmed together. ArchiveBytes confirms stored size, not successful extraction. In staging unzip the archive and check diagnostics.txt for log status. The archive is unencrypted and visible to customers with access to the ticket. Review sharing and retention.
