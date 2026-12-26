import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import {Injectable} from "@nestjs/common";
import {OAUTH_METADATA_DOCUMENT_MAX_BYTES, OAUTH_METADATA_DOCUMENT_TIMEOUT_MS} from "./oauth.constants";
import {OAuthException} from "./oauth.errors";

const BLOCKED_RANGES = new net.BlockList();
for (const [address, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
] as const) {
    BLOCKED_RANGES.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
    // Unspecified, loopback and the deprecated IPv4-compatible addresses (::a.b.c.d).
    ["::", 96],
    // IPv4-mapped addresses (::ffff:a.b.c.d) are matched against the IPv4 rules by BlockList itself.
    // NAT64, Teredo and 6to4 embed an IPv4 address, which may be private.
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["2001::", 32],
    ["2002::", 16],
    ["100::", 64],
    ["2001:db8::", 32],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
] as const) {
    BLOCKED_RANGES.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
    const family = net.isIP(address);
    if (family === 0) return false;
    return !BLOCKED_RANGES.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Downloads Client ID Metadata Documents. The client_id is a URL chosen by whoever starts the
 * authorization, so the request is confined: HTTPS only, public addresses only (checked on the
 * address the socket connects to, which defeats DNS rebinding), no redirect, bounded time and size.
 */
@Injectable()
export class ClientMetadataFetcher {
    async fetch(url: URL, timeoutMs = OAUTH_METADATA_DOCUMENT_TIMEOUT_MS): Promise<unknown> {
        if (url.protocol !== "https:") {
            throw new OAuthException("invalid_client", "client_id must be an https URL");
        }
        // Node skips `lookup` when the host is an IP literal.
        const host = url.hostname.replace(/^\[|\]$/g, "");
        if (net.isIP(host) && !isPublicAddress(host)) {
            throw new OAuthException("invalid_client", "client_id must not point to a non-public address");
        }
        const body = await new Promise<string>((resolve, reject) => {
            const request = https.request(
                url,
                {
                    method: "GET",
                    headers: {accept: "application/json"},
                    lookup: (hostname, options, callback) => {
                        dns.lookup(hostname, {...options, all: true}, (error, addresses) => {
                            if (error) return callback(error, "", 0);
                            const list = addresses as dns.LookupAddress[];
                            const blocked = list.find((entry) => !isPublicAddress(entry.address));
                            if (blocked || list.length === 0) {
                                return callback(new Error(`${hostname} resolves to a non-public address`), "", 0);
                            }
                            if (options.all) return callback(null, list as never);
                            callback(null, list[0].address, list[0].family);
                        });
                    },
                },
                (response) => {
                    if (response.statusCode !== 200) {
                        response.resume();
                        return reject(new Error(`status ${response.statusCode}`));
                    }
                    const chunks: Buffer[] = [];
                    let size = 0;
                    response.on("data", (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > OAUTH_METADATA_DOCUMENT_MAX_BYTES) {
                            request.destroy(new Error("document too large"));
                            return;
                        }
                        chunks.push(chunk);
                    });
                    response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
                    response.on("error", reject);
                },
            );
            // The `timeout` option only bounds inactivity: a server sending a byte now and then would
            // hold the connection for hours.
            const deadline = setTimeout(() => request.destroy(new Error("timeout")), timeoutMs);
            request.on("close", () => clearTimeout(deadline));
            request.on("error", reject);
            request.end();
        }).catch((error: Error) => {
            throw new OAuthException("invalid_client", `Client metadata document unavailable: ${error.message}`);
        });
        try {
            return JSON.parse(body);
        } catch {
            throw new OAuthException("invalid_client", "Client metadata document is not valid JSON");
        }
    }
}
