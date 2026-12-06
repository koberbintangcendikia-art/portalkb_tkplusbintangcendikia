// Netlify Function: frontend -> Apps Script Web App
// Requires environment variable APPS_SCRIPT_URL (scope: Functions; context: Production).
exports.handler = async function (event) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  if (event.httpMethod === 'GET') {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ ok: true, service: 'Bintang Cendikia API proxy', configured: Boolean(process.env.APPS_SCRIPT_URL) })
    };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ ok: false, error: 'Metode tidak diizinkan.' }) };
  }

  const target = String(process.env.APPS_SCRIPT_URL || '').trim();
  if (!target) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ ok: false, error: 'Environment variable APPS_SCRIPT_URL belum tersedia untuk Netlify Function. Atur Scope Functions dan Deploy context Production, lalu deploy ulang.' })
    };
  }

  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec(?:\?.*)?$/.test(target)) {
    return { statusCode: 500, headers, body: JSON.stringify({ ok: false, error: 'APPS_SCRIPT_URL tidak sesuai format URL Web App Apps Script yang berakhiran /exec.' }) };
  }

  try {
    const requestBody = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64').toString('utf8')
      : (event.body || '{}');

    // Validate JSON before forwarding.
    JSON.parse(requestBody);

    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody,
      redirect: 'follow'
    });
    const text = await upstream.text();
    return {
      statusCode: upstream.ok ? 200 : upstream.status,
      headers: { ...headers, 'X-Proxy-Upstream-Status': String(upstream.status) },
      body: text || JSON.stringify({ ok: false, error: 'Google Apps Script mengirim respons kosong.' })
    };
  } catch (error) {
    return {
      statusCode: 502,
      headers,
      body: JSON.stringify({ ok: false, error: 'Proxy gagal menghubungi Apps Script: ' + (error && error.message ? error.message : 'kesalahan tidak diketahui') })
    };
  }
};
