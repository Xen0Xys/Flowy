import {Module} from "@nestjs/common";
import {appInfo} from "../../common/helper/app-info";
import {UpdatesController} from "./updates.controller";
import {CURRENT_VERSION, UpdatesService} from "./updates.service";
import {UpdatesTask} from "./updates.task";

@Module({
    controllers: [UpdatesController],
    providers: [
        {
            provide: CURRENT_VERSION,
            useFactory: (): string => {
                const {version} = appInfo();
                return version === "unknown" ? "" : version;
            },
        },
        UpdatesService,
        UpdatesTask,
    ],
})
export class UpdatesModule {}
