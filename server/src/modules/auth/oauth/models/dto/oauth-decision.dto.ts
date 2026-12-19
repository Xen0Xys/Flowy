import {IsBoolean, IsNotEmpty} from "class-validator";

export class OAuthDecisionDto {
    @IsNotEmpty()
    @IsBoolean()
    approve: boolean;

    constructor(partial: Partial<OAuthDecisionDto>) {
        Object.assign(this, partial);
    }
}
