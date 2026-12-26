import {TransactionModule} from "./modules/accounting/transaction/transaction.module";
import {RecurringTransactionModule} from "./modules/accounting/recurring-transaction/recurring-transaction.module";
import {ReferenceModule} from "./modules/accounting/reference/reference.module";
import {TransferModule} from "./modules/accounting/transfer/transfer.module";
import {AccountModule} from "./modules/accounting/account/account.module";
import {BudgetModule} from "./modules/accounting/budget/budget.module";
import {ReportModule} from "./modules/accounting/report/report.module";
import {ClassSerializerInterceptor, Module} from "@nestjs/common";
import {FamilyModule} from "./modules/users/family/family.module";
import {HelperModule} from "./modules/helper/helper.module";
import {UserModule} from "./modules/users/user/user.module";
import {ConfigModule, ConfigService} from "@nestjs/config";
import {AdminModule} from "./modules/admin/admin.module";
import {UpdatesModule} from "./modules/updates/updates.module";
import {APP_FILTER, APP_GUARD, APP_INTERCEPTOR} from "@nestjs/core";
import {AuthModule} from "./modules/auth/auth.module";
import {MfaModule} from "./modules/auth/mfa/mfa.module";
import {SsoModule} from "./modules/auth/sso/sso.module";
import {AppThrottlerGuard, throttlerOptions} from "./common/guards/app-throttler.guard";
import {PrismaExceptionFilter} from "./common/filters/prisma-exception.filter";
import {ThrottlerModule} from "@nestjs/throttler";
import {ScheduleModule} from "@nestjs/schedule";
import {AppController} from "./app.controller";
import {envSchema} from "./common/config/env.schema";
import {JwtModule} from "@nestjs/jwt";
import {AuditModule} from "./modules/audit/audit.module";
import {RequestContextInterceptor} from "./common/interceptors/request-context.interceptor";
import {OAuthModule} from "./modules/auth/oauth/oauth.module";
import {FlowyMcpModule} from "./modules/mcp/flowy-mcp.module";

@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
            validationSchema: envSchema,
        }),
        JwtModule.registerAsync({
            global: true,
            inject: [ConfigService],
            useFactory: (configService: ConfigService) => ({
                secret: configService.get<string>("APP_SECRET"),
                signOptions: {
                    expiresIn: "30d",
                    algorithm: "HS512",
                    issuer: configService.get<string>("APP_NAME"),
                },
                verifyOptions: {
                    algorithms: ["HS512"],
                    issuer: configService.get<string>("APP_NAME"),
                },
            }),
        }),
        ScheduleModule.forRoot(),
        ThrottlerModule.forRootAsync({
            inject: [ConfigService],
            useFactory: (config: ConfigService) =>
                throttlerOptions(
                    config.getOrThrow<number>("THROTTLE_TTL_MS"),
                    config.getOrThrow<number>("THROTTLE_LIMIT"),
                ),
        }),
        HelperModule,
        AuditModule,
        UserModule,
        AuthModule,
        MfaModule,
        SsoModule,
        AdminModule,
        UpdatesModule,
        FamilyModule,
        AccountModule,
        TransactionModule,
        TransferModule,
        ReferenceModule,
        BudgetModule,
        RecurringTransactionModule,
        ReportModule,
        OAuthModule,
        FlowyMcpModule,
    ],
    controllers: [AppController],
    providers: [
        {
            provide: APP_GUARD,
            useClass: AppThrottlerGuard,
        },
        {
            provide: APP_INTERCEPTOR,
            useClass: RequestContextInterceptor,
        },
        {
            provide: APP_INTERCEPTOR,
            useClass: ClassSerializerInterceptor,
        },
        {
            provide: APP_FILTER,
            useClass: PrismaExceptionFilter,
        },
    ],
})
export class AppModule {}
