import { NextResponse, type NextRequest } from 'next/server';

/** Cheap pre-check: no session cookie means no dashboard. The API still validates every request. */
export function middleware(req: NextRequest) {
  if (!req.cookies.get('pw_admin')) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!login|_next/static|_next/image|favicon.ico).*)'],
};
