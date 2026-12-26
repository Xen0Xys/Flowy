import {Module} from "@nestjs/common";
import {McpModule} from "@nestjs/mcp";
import {appInfo} from "../../common/helper/app-info";
import {AccountModule} from "../accounting/account/account.module";
import {BudgetModule} from "../accounting/budget/budget.module";
import {RecurringTransactionModule} from "../accounting/recurring-transaction/recurring-transaction.module";
import {ReferenceModule} from "../accounting/reference/reference.module";
import {ReportModule} from "../accounting/report/report.module";
import {TransactionModule} from "../accounting/transaction/transaction.module";
import {TransferModule} from "../accounting/transfer/transfer.module";
import {OAuthModule} from "../auth/oauth/oauth.module";
import {OAuthService} from "../auth/oauth/oauth.service";
import {McpConfigService} from "../helper/mcp-config.service";
import {PrismaService} from "../helper/prisma.service";
import {MCP_SCOPE_WRITE, MCP_SCOPES, McpAuthExtra} from "./mcp-auth.types";
import {McpCallerService} from "./mcp-caller.service";
import {McpReadAuditInterceptor} from "./mcp-read-audit.interceptor";
import {McpSettingsController} from "./mcp-settings.controller";
import {McpSettingsService} from "./mcp-settings.service";
import {FlowyTokenVerifier} from "./mcp-token.verifier";
import {AccountTools} from "./tools/account.tools";
import {BudgetTools} from "./tools/budget.tools";
import {RecurringTools} from "./tools/recurring.tools";
import {ReferenceTools} from "./tools/reference.tools";
import {ReportTools} from "./tools/report.tools";
import {TransactionTools} from "./tools/transaction.tools";

const INSTRUCTIONS = `Flowy is a personal finance manager: bank accounts, transactions, categories, merchants, budgets,
recurring transactions and reports. Amounts are in the account currency; negative amounts are expenses.
Depending on the user's privacy settings, transaction labels may be replaced by the merchant or category
name, or left out: do not guess them. Ask before deleting anything.`;

@Module({
    imports: [
        OAuthModule,
        AccountModule,
        TransactionModule,
        TransferModule,
        ReferenceModule,
        BudgetModule,
        RecurringTransactionModule,
        ReportModule,
        McpModule.forRootAsync({
            imports: [OAuthModule],
            inject: [OAuthService, PrismaService, McpConfigService],
            useFactory: (oauth: OAuthService, prisma: PrismaService, mcpConfig: McpConfigService) => ({
                name: "flowy",
                title: "Flowy",
                version: appInfo().version,
                instructions: INSTRUCTIONS,
                // Localhost only by default. Requests carry a bearer token, never a cookie: another site gains nothing.
                http: {allowedOrigins: false},
                auth: {
                    verifier: new FlowyTokenVerifier(oauth, prisma, mcpConfig),
                    resource: mcpConfig.resource(),
                    authorizationServers: [mcpConfig.issuer()],
                    scopesSupported: [...MCP_SCOPES],
                    resourceName: "Flowy",
                },
                // Write tools are not even listed to a client the user did not allow to write.
                filter: (primitives, serving) => {
                    const auth = serving.authInfo?.extra as McpAuthExtra | undefined;
                    if (auth?.canWrite) return {};
                    return {tools: primitives.tools.filter((tool) => !tool.options.scopes?.includes(MCP_SCOPE_WRITE))};
                },
            }),
        }),
    ],
    controllers: [McpSettingsController],
    providers: [
        McpSettingsService,
        McpCallerService,
        McpReadAuditInterceptor,
        AccountTools,
        TransactionTools,
        ReferenceTools,
        BudgetTools,
        RecurringTools,
        ReportTools,
    ],
})
export class FlowyMcpModule {}
