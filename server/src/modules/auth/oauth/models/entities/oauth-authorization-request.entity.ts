import {OAuthClientKind} from "../../../../../../prisma/generated/enums";

export class OAuthAuthorizationRequestEntity {
    id: string;
    clientId: string;
    clientName: string;
    clientUri: string | null;
    logoUri: string | null;
    clientKind: OAuthClientKind;
    /** Where the browser goes after the decision, shown so the user can spot an impostor. */
    redirectHost: string;
    scopes: string[];
    expiresAt: Date;
    mcpEnabled: boolean;
    writeEnabled: boolean;

    constructor(partial: Partial<OAuthAuthorizationRequestEntity>) {
        Object.assign(this, partial);
    }
}
