import { BasePadlock, DeviousPadlockUpdateData, KeyHolderMinimumRole } from "src/modules/deviousPadlock";
import { IsArray, IsBoolean, isEnum, IsIn, IsNumber, IsOptional, IsString, Matches, Type, ValidateNested } from "zois-core/validation";
import { ValidateWith } from "./decorators";

class CombinationToLockDto {
    @IsIn(["PIN-Code", "password"])
    type!: "PIN-Code" | "password";

    // Allow empty string so keyholders can remotely reset an existing combination
    @IsString()
    @Matches(/^[a-zA-Z0-9!@#$%^&*]*$/, {
        message: "combination contains invalid characters"
    })
    value!: string;
}

export class PadlockConfigDto implements DeviousPadlockUpdateData {
    @IsOptional()
    @ValidateWith((dto) => isEnum(dto.baseLock, BasePadlock))
    baseLock?: BasePadlock;

    @IsOptional()
    @ValidateWith((dto) => isEnum(dto.minimumRole, KeyHolderMinimumRole))
    minimumRole?: KeyHolderMinimumRole;

    @IsOptional()
    @IsArray()
    @IsNumber({}, { each: true })
    memberNumbers?: number[];

    @IsOptional()
    @IsString()
    note?: string;

    @IsOptional()
    @IsBoolean()
    preventCheatCommands?: boolean;

    @IsOptional()
    @IsBoolean()
    preventCheatButtons?: boolean;

    @IsOptional()
    @IsString()
    combinationToUnlock?: string;
}

export class UpdatePadlockMessageDto {
    @IsString()
    @ValidateWith((obj) => {
        const g = AssetGroupGet("Female3DCG", obj.groupName);
        return !!g && g.IsItem();
    })
    groupName!: AssetGroupItemName;

    @Type(() => PadlockConfigDto)
    @ValidateNested()
    config!: PadlockConfigDto;

    @IsOptional()
    @IsNumber()
    targetMemberNumber?: number;
}
