// For a trusted Feishu receiver only. The caller MUST authenticate the
// platform, verify freshness and decrypt the event before using this mapper.
// This module never opens a network listener, starts a model or sends a reply.
function requireEvent(ok) {
  if (!ok) throw new TypeError('Unsupported Feishu event')
}

function id(value) {
  requireEvent(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 200 &&
      !/[\s\u0000-\u001f\u007f]/u.test(value),
  )
  return value
}

/** Project a verified, decrypted V2 envelope into the fixed MCP input shape.
 * The message ID stays stable when Feishu delivers the same message again.
 * Do not forward a platform token, display name, mention metadata or profile.
 */
export function fromVerifiedFeishuEvent(envelope) {
  const header = envelope?.header
  const sender = envelope?.event?.sender
  const message = envelope?.event?.message
  requireEvent(
    envelope?.schema === '2.0' &&
      header?.event_type === 'im.message.receive_v1' &&
      message?.chat_type === 'p2p' &&
      message?.message_type === 'text' &&
      sender?.sender_type === 'user',
  )
  const tenantKey = id(header.tenant_key)
  if (sender.tenant_key !== undefined) requireEvent(sender.tenant_key === tenantKey)
  const requestId = id(message.message_id)
  requireEvent(
    requestId.length <= 160 && typeof message.content === 'string' && message.content.length <= 32768,
  )
  let content
  try {
    content = JSON.parse(message.content)
  } catch {
    throw new TypeError('Invalid Feishu text content')
  }
  const text = content?.text
  requireEvent(
    typeof text === 'string' &&
      text.trim() &&
      Array.from(text).length <= 4000 &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text),
  )
  return {
    requestId,
    text,
    appId: id(header.app_id),
    tenantKey,
    openId: id(sender.sender_id?.open_id),
    chatId: id(message.chat_id),
    chatType: 'p2p',
    senderType: 'user',
    messageType: 'text',
  }
}

/** Use an already connected, per-binding MCP client controlled by the receiver.
 * The result is an intake receipt, never evidence that a case action occurred.
 */
export async function relayVerifiedFeishuEvent(client, envelope) {
  const args = fromVerifiedFeishuEvent(envelope)
  const info = client.getServerVersion()
  if (info?.name !== 'suitagent-feishu-inbox' || info.version !== '0.8.1') {
    throw new TypeError('Expected the SuitAgent 0.8.1 Feishu demo inbox')
  }
  const reply = await client.callTool({ name: 'suitagent_feishu_receive', arguments: args })
  const result = reply?.structuredContent
  if (
    reply?.isError !== false ||
    !['pending', 'queued', 'dismissed'].includes(result?.state) ||
    typeof result?.receiptId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(result.receiptId)
  ) {
    throw new Error('No valid inbox receipt. Check the binding and query the original message ID.')
  }
  return { receiptId: result.receiptId, state: result.state }
}
