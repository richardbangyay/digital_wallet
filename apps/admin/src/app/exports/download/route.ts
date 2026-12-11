import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { API_BASE_URL, SESSION_COOKIE } from '@/lib/api';

/**
 * Streams a compliance export from the API to the browser. The admin token is read from the httpOnly
 * cookie here, so it is never exposed to client-side code. The API's HMAC signature is passed through.
 */
export async function GET(req: NextRequest) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return NextResponse.redirect(new URL('/login', req.url));

  const sp = req.nextUrl.searchParams;
  const qs = new URLSearchParams();
  for (const k of ['from', 'to', 'txType', 'tier', 'format']) {
    const v = sp.get(k);
    if (v) qs.set(k, v);
  }
  if (sp.get('to')) qs.set('to', `${sp.get('to')}T23:59:59.999Z`);
  const minUsd = sp.get('minUsd');
  if (minUsd) qs.set('minAmountCents', String(Math.round(Number(minUsd) * 100)));

  const res = await fetch(`${API_BASE_URL}/admin/exports/transactions?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (res.status === 401) return NextResponse.redirect(new URL('/login?expired=1', req.url));
  if (!res.ok) return NextResponse.json(await res.json().catch(() => ({ error: 'EXPORT_FAILED' })), { status: res.status });

  return new NextResponse(res.body, {
    status: 200,
    headers: {
      'Content-Type': res.headers.get('content-type') ?? 'application/octet-stream',
      'Content-Disposition': res.headers.get('content-disposition') ?? 'attachment',
      'X-Export-Signature': res.headers.get('x-export-signature') ?? '',
      'X-Export-Row-Count': res.headers.get('x-export-row-count') ?? '',
      'Cache-Control': 'no-store',
    },
  });
}
