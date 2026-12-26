import {Controller, Get, Query, UseGuards} from "@nestjs/common";
import {ApiBearerAuth} from "@nestjs/swagger";
import {User} from "../../common/decorators/user.decorator";
import {InstanceOwnerGuard} from "../../common/guards/instance-owner.guard";
import {JwtAuthGuard} from "../../common/guards/jwt-auth.guard";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {AuditQueryService} from "./audit-query.service";
import {AdminListAuditLogsDto, ListAuditLogsDto} from "./models/dto/list-audit-logs.dto";
import {AuditLogPageEntity} from "./models/entities/audit-log.entity";

@Controller()
export class AuditController {
    constructor(private readonly auditQuery: AuditQueryService) {}

    @Get("audit")
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    async list(@User() user: UserEntity, @Query() filters: ListAuditLogsDto): Promise<AuditLogPageEntity> {
        return this.auditQuery.listForUser(user, filters);
    }

    @Get("admin/audit")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async listAll(@Query() filters: AdminListAuditLogsDto): Promise<AuditLogPageEntity> {
        return this.auditQuery.listAll(filters);
    }
}
