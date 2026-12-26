import {Injectable, UnauthorizedException} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {PrismaService} from "../helper/prisma.service";
import {UserService} from "../users/user/user.service";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {McpLabelPresenter} from "./mcp-label.presenter";
import type {McpAuthExtra} from "./mcp-auth.types";

export interface McpCaller {
    user: UserEntity;
    auth: McpAuthExtra;
    labels: McpLabelPresenter;
}

/** The Flowy user behind an MCP call, from the token the verifier accepted. */
@Injectable()
export class McpCallerService {
    constructor(private readonly prisma: PrismaService) {}

    async resolve(context: McpContext): Promise<McpCaller> {
        const auth = context.authInfo?.extra as McpAuthExtra | undefined;
        if (!auth?.userId) throw new UnauthorizedException();
        const user = await this.prisma.users.findUnique({where: {id: auth.userId}});
        if (!user) throw new UnauthorizedException();
        return {user: UserService.toUserEntity(user), auth, labels: new McpLabelPresenter(auth.labelMode)};
    }
}
