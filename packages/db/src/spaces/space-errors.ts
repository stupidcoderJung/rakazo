import { ClientError } from "@rakazo/core";
export class SpaceLimitError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Space limit reached");
    this.name = "SpaceLimitError";
  }
}

export class InvalidSpaceNameError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Space name must be readable and between 1 and 60 characters");
    this.name = "InvalidSpaceNameError";
  }
}

export class SpaceNotFoundError extends ClientError {
  constructor() {
    super("NOT_FOUND", "Space not found");
    this.name = "SpaceNotFoundError";
  }
}

export class CannotDeleteDefaultSpaceError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The default space cannot be deleted");
    this.name = "CannotDeleteDefaultSpaceError";
  }
}

export class CannotDeleteLastSpaceError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The last remaining space cannot be deleted");
    this.name = "CannotDeleteLastSpaceError";
  }
}

export class CannotDeleteSpaceAsNonOwnerError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Only the space owner can delete it");
    this.name = "CannotDeleteSpaceAsNonOwnerError";
  }
}

export class CannotRenameSpaceAsNonOwnerError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Only the space owner can rename it");
    this.name = "CannotRenameSpaceAsNonOwnerError";
  }
}
