import {Body, Controller, Get, Patch, UseGuards} from "@nestjs/common";
import {ApiBearerAuth} from "@nestjs/swagger";
import {JwtAuthGuard} from "../../common/guards/jwt-auth.guard";
import {User} from "../../common/decorators/user.decorator";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {McpSettingsService} from "./mcp-settings.service";
import {UpdateMcpSettingsDto} from "./models/dto/update-mcp-settings.dto";
import {McpSettingsEntity} from "./models/entities/mcp-settings.entity";

@Controller("mcp/settings")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class McpSettingsController {
    constructor(private readonly settings: McpSettingsService) {}

    @Get()
    async get(@User() user: UserEntity): Promise<McpSettingsEntity> {
        return this.settings.get(user);
    }

    @Patch()
    async update(@User() user: UserEntity, @Body() body: UpdateMcpSettingsDto): Promise<McpSettingsEntity> {
        return this.settings.update(user, body);
    }
}
