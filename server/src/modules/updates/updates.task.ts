import {Injectable, Logger, OnModuleInit} from "@nestjs/common";
import {Cron, CronExpression} from "@nestjs/schedule";
import {UpdatesService} from "./updates.service";
import {nodeEnv} from "../../common/helper/app-info";

@Injectable()
export class UpdatesTask implements OnModuleInit {
    private readonly logger = new Logger(UpdatesTask.name);

    constructor(private readonly updatesService: UpdatesService) {}

    async onModuleInit(): Promise<void> {
        if (nodeEnv() === "test") {
            this.logger.debug("Skipping bootstrap update check in test environment");
            return;
        }
        this.logger.log("Startup: fetching latest release from GitHub");
        await this.updatesService.refresh();
    }

    @Cron(CronExpression.EVERY_5_MINUTES)
    async runScheduled(): Promise<void> {
        if (nodeEnv() === "test") return;
        await this.updatesService.refresh();
    }
}
