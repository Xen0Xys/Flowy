import {OAuthClientKind} from "../../../../../../prisma/generated/enums";

export class OAuthGrantEntity {
    id: string;
    clientId: string;
    clientName: string;
    clientUri: string | null;
    logoUri: string | null;
    clientKind: OAuthClientKind;
    scopes: string[];
    lastUsedAt: Date | null;
    createdAt: Date;

    constructor(partial: Partial<OAuthGrantEntity>) {
        Object.assign(this, partial);
    }
}
