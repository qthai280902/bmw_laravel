<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class NormalizeReverseProxyHeaders
{
    /**
     * Normalize reverse-proxy / Cloudflare Workers headers before signed-URL validation or URL generation.
     */
    public function handle(Request $request, Closure $next): Response
    {
        $rawProto = $this->firstHeaderValue($request->headers->get('X-Forwarded-Proto'));
        $rawPort = $this->firstHeaderValue($request->headers->get('X-Forwarded-Port'));
        $rawForwardedHost = $this->firstHeaderValue($request->headers->get('X-Forwarded-Host'));
        $rawHost = $this->firstHeaderValue($request->headers->get('Host'));
        $forwardedSsl = strtolower($this->firstHeaderValue($request->headers->get('X-Forwarded-Ssl')));
        $cfScheme = $this->extractCfVisitorScheme($request->headers->get('CF-Visitor'));

        $protoLower = strtolower($rawProto);
        $hasHttpsProto = in_array($protoLower, ['https', 'on', 'ssl', '1'], true);
        $hasCloudflareHttps = $cfScheme === 'https' || $forwardedSsl === 'on';

        $effectiveHost = strtolower($rawForwardedHost !== '' ? $rawForwardedHost : $rawHost);
        $isExplicitLocalHost = str_starts_with($effectiveHost, 'localhost')
            || str_starts_with($effectiveHost, '127.0.0.1');

        $isProductionHttpsApp = app()->environment('production')
            && str_starts_with((string) config('app.url'), 'https://');

        $isEdgeHttps = $hasHttpsProto
            || $hasCloudflareHttps
            || ($rawPort === '443' && ! ($protoLower === 'http' && $isExplicitLocalHost))
            || ($isProductionHttpsApp && ! $isExplicitLocalHost);

        if ($isEdgeHttps) {
            $request->headers->set('X-Forwarded-Proto', 'https');
            $request->server->set('HTTPS', 'on');
            $request->server->set('REQUEST_SCHEME', 'https');

            if ($rawPort === '' || $rawPort === '80' || $rawPort === '443') {
                $request->headers->set('X-Forwarded-Port', '443');
            } else {
                $request->headers->set('X-Forwarded-Port', $rawPort);
            }

            if ($rawForwardedHost !== '') {
                $request->headers->set('X-Forwarded-Host', $this->stripDefaultPort($rawForwardedHost, '443'));
            }
            if ($rawHost !== '') {
                $request->headers->set('Host', $this->stripDefaultPort($rawHost, '443'));
            }
        } else {
            if ($rawProto !== '') {
                $request->headers->set('X-Forwarded-Proto', $protoLower);
            }
            if ($rawPort !== '') {
                $request->headers->set('X-Forwarded-Port', $rawPort);
            }
            if ($rawForwardedHost !== '') {
                $request->headers->set('X-Forwarded-Host', $this->stripDefaultPort($rawForwardedHost, '80'));
            }
            if ($rawHost !== '') {
                $request->headers->set('Host', $this->stripDefaultPort($rawHost, '80'));
            }
        }

        if (app()->bound('url')) {
            app('url')->setRequest($request);
        }

        return $next($request);
    }

    private function firstHeaderValue(?string $raw): string
    {
        if (! is_string($raw) || trim($raw) === '') {
            return '';
        }

        $parts = explode(',', $raw);

        return trim($parts[0]);
    }

    private function extractCfVisitorScheme(?string $cfVisitor): ?string
    {
        if (! is_string($cfVisitor) || trim($cfVisitor) === '') {
            return null;
        }

        $decoded = json_decode($cfVisitor, true);
        if (! is_array($decoded) || ! isset($decoded['scheme'])) {
            return null;
        }

        return strtolower(trim((string) $decoded['scheme']));
    }

    private function stripDefaultPort(string $host, string $defaultPort): string
    {
        return (string) preg_replace('/:'.preg_quote($defaultPort, '/').'$/', '', $host);
    }
}
