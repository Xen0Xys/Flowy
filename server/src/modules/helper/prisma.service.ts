import {Injectable, Logger} from "@nestjs/common";
import type {OnModuleDestroy, OnModuleInit} from "@nestjs/common";
import {ConfigService} from "@nestjs/config";
import {PrismaPg} from "@prisma/adapter-pg";
import {PrismaClient} from "../../../prisma/generated/client";

/** Client accepted by services that can run inside or outside an interactive transaction. */
export type TxClient = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

/**
 * For transactions that journal many rows (import, account or user deletion): the 5 s Prisma allows by
 * default would roll them back on a large account.
 */
export const LONG_TRANSACTION = {timeout: 60_000};

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
    static readonly logger: Logger = new Logger(PrismaService.name);

    constructor(configService: ConfigService) {
        super({adapter: new PrismaPg({connectionString: configService.getOrThrow<string>("DATABASE_URL")})});

        // Returning the extended client from the constructor makes Nest inject it in place of `this`.
        return this.$extends({
            query: {
                async $allOperations({operation, model, args, query}) {
                    const start = performance.now();
                    const result = await query(args);
                    const durationMs = performance.now() - start;
                    PrismaService.logger.debug(`${model ?? "raw"} ${operation} ${durationMs.toFixed(1)}ms`);
                    return result;
                },
            },
        }) as unknown as PrismaService;
    }

    async onModuleInit(): Promise<void> {
        // With a driver adapter `$connect()` does not open a connection: query once to fail fast.
        await this.$queryRaw`SELECT 1`;
        PrismaService.logger.log("Database connected");
    }

    async onModuleDestroy(): Promise<void> {
        await this.$disconnect();
    }

    /** Return `tx` when called inside a transaction, the root client otherwise. */
    withTx(tx?: TxClient): TxClient {
        return tx ?? this;
    }
}
