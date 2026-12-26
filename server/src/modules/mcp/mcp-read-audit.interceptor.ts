import {CallHandler, ExecutionContext, Injectable, NestInterceptor} from "@nestjs/common";
import {McpExecutionContext} from "@nestjs/mcp";
import {from, mergeMap, Observable} from "rxjs";
import {AuditOperation} from "../../../prisma/generated/enums";
import {RequestContext} from "../../common/context/request-context";
import {AccountAccessService} from "../accounting/account/account-access.service";
import {AuditService} from "../audit/audit.service";
import {PrismaService} from "../helper/prisma.service";

/** Records what an MCP client read: which tool, with which arguments, on which account. */
@Injectable()
export class McpReadAuditInterceptor implements NestInterceptor {
    constructor(
        private readonly audit: AuditService,
        private readonly prisma: PrismaService,
        private readonly accountAccess: AccountAccessService,
    ) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType<string>() !== "mcp") return next.handle();
        const mcp = McpExecutionContext.create(context);
        const input = (mcp.getInput<Record<string, unknown>>() ?? {}) as Record<string, unknown>;
        return next
            .handle()
            .pipe(mergeMap((result) => from(this.record(mcp.getName() ?? "unknown", input).then(() => result))));
    }

    private async record(tool: string, input: Record<string, unknown>): Promise<void> {
        const accountId = typeof input.accountId === "string" ? input.accountId : undefined;
        const userId = RequestContext.current()?.actorUserId;
        // Some tools answer an empty list for an account out of reach: its owner must not see a read.
        const reachable = accountId && userId ? await this.accountAccess.getAccessLevel({id: userId}, accountId) : null;
        const account = reachable
            ? await this.prisma.accounts.findUnique({where: {id: accountId}, select: {user_id: true}})
            : null;
        await this.audit.record(undefined, {
            operation: AuditOperation.READ,
            action: `mcp.${tool}`.slice(0, 64),
            accountId: account ? accountId : undefined,
            accountOwnerId: account?.user_id,
            metadata: {input},
        });
    }
}
