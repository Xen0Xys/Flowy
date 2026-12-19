import {Controller, Get, ServiceUnavailableException} from "@nestjs/common";
import {SkipThrottle} from "@nestjs/throttler";
import {appInfo} from "./common/helper/app-info";
import {PrismaService} from "./modules/helper/prisma.service";
import {HealthResponseEntity} from "./models/entities/health-response.entity";
import {VersionResponseEntity} from "./models/entities/version-response.entity";

@SkipThrottle()
@Controller()
export class AppController {
    constructor(private readonly prisma: PrismaService) {}

    /** Running server version, read from `package.json`. */
    @Get("version")
    getVersion(): VersionResponseEntity {
        return {version: appInfo().version};
    }

    /**
     * Liveness probe: `{status: "ok"}` as soon as the process serves HTTP. Does not check the
     * database, so a database outage does not get the container restarted in a loop.
     */
    @Get("health")
    getHealth(): HealthResponseEntity {
        return {status: "ok"};
    }

    /** Readiness probe: also checks that the database answers. 503 otherwise. */
    @Get("health/ready")
    async getReadiness(): Promise<HealthResponseEntity> {
        try {
            await this.prisma.$queryRaw`SELECT 1`;
        } catch {
            throw new ServiceUnavailableException("Database unavailable");
        }
        return {status: "ok"};
    }
}
