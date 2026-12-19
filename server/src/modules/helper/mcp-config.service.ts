import {Injectable} from "@nestjs/common";
import {ConfigKey} from "../../../prisma/generated/enums";
import {PrismaService} from "./prisma.service";

/**
 * Public URLs of the OAuth authorization server and MCP resource Flowy exposes. Both live on the
 * backend: the issuer is `BACKEND_URL` and the MCP endpoint `${BACKEND_URL}/mcp`.
 */
@Injectable()
export class McpConfigService {
    constructor(private readonly prisma: PrismaService) {}

    /** Clients outside the server need a public URL: MCP cannot be turned on without it. */
    hasPublicUrls(): boolean {
        return !!process.env.BACKEND_URL?.trim() && !!process.env.FRONTEND_URL?.trim();
    }

    issuer(): string {
        const explicit = process.env.BACKEND_URL?.trim();
        if (explicit) return explicit.replace(/\/+$/, "");
        const port = process.env.PORT ?? "4000";
        const prefix = process.env.PREFIX ?? "";
        const suffix = prefix ? (prefix.startsWith("/") ? prefix : `/${prefix}`) : "";
        return `http://localhost:${port}${suffix}`.replace(/\/+$/, "");
    }

    resource(): string {
        return `${this.issuer()}/mcp`;
    }

    frontendUrl(path: string): string {
        const base = (process.env.FRONTEND_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
        return `${base}${path.startsWith("/") ? path : `/${path}`}`;
    }

    async isEnabled(): Promise<boolean> {
        const row = await this.prisma.config.findUnique({where: {key: ConfigKey.MCP_ENABLED}});
        return row?.value === "true";
    }
}
