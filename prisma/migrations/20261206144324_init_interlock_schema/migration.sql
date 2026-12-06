-- CreateEnum
CREATE TYPE "JunctionMode" AS ENUM ('AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED');

-- CreateEnum
CREATE TYPE "Direction" AS ENUM ('NORTH_SOUTH', 'EAST_WEST');

-- CreateEnum
CREATE TYPE "SignalColor" AS ENUM ('RED', 'YELLOW', 'GREEN');

-- CreateEnum
CREATE TYPE "SignalPhase" AS ENUM ('ALL_RED_IDLE', 'NS_GREEN', 'NS_YELLOW', 'NS_ALL_RED', 'EW_GREEN', 'EW_YELLOW', 'EW_ALL_RED', 'FAIL_SAFE_RED');

-- CreateEnum
CREATE TYPE "SimulatorMode" AS ENUM ('AUTO_ACK', 'DELAYED_ACK', 'NACK', 'OFFLINE');

-- CreateEnum
CREATE TYPE "ControllerStatus" AS ENUM ('ONLINE', 'OFFLINE', 'TIMEOUT');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE');

-- CreateEnum
CREATE TYPE "TelemetryEventType" AS ENUM ('VEHICLE_ARRIVED', 'VEHICLE_CLEARED');

-- CreateEnum
CREATE TYPE "CommandAckStatus" AS ENUM ('PENDING', 'ACK', 'NACK', 'TIMEOUT');

-- CreateTable
CREATE TABLE "Junction" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "JunctionMode" NOT NULL DEFAULT 'AUTOMATIC',
    "currentPhase" "SignalPhase" NOT NULL DEFAULT 'ALL_RED_IDLE',
    "phaseStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desiredNsSignal" "SignalColor" NOT NULL DEFAULT 'RED',
    "desiredEwSignal" "SignalColor" NOT NULL DEFAULT 'RED',
    "actualNsSignal" "SignalColor" NOT NULL DEFAULT 'RED',
    "actualEwSignal" "SignalColor" NOT NULL DEFAULT 'RED',
    "nsQueueCount" INTEGER NOT NULL DEFAULT 0,
    "ewQueueCount" INTEGER NOT NULL DEFAULT 0,
    "nsLastGreenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ewLastGreenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "targetDirection" "Direction",
    "emergencyDirection" "Direction",
    "manualDirection" "Direction",
    "manualExpiresAt" TIMESTAMP(3),
    "controllerStatus" "ControllerStatus" NOT NULL DEFAULT 'ONLINE',
    "simulatorMode" "SimulatorMode" NOT NULL DEFAULT 'AUTO_ACK',
    "simulatorDelayMs" INTEGER NOT NULL DEFAULT 150,
    "pendingCommandId" TEXT,
    "degradedReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Junction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehiclePresence" (
    "id" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "direction" "Direction" NOT NULL,
    "isPresent" BOOLEAN NOT NULL DEFAULT true,
    "lastSequenceNo" INTEGER NOT NULL,
    "arrivedAt" TIMESTAMP(3),
    "clearedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehiclePresence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelemetryEvent" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "eventType" "TelemetryEventType" NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "direction" "Direction" NOT NULL,
    "sequenceNo" INTEGER NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "applied" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelemetryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControllerCommand" (
    "id" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "desiredNsSignal" "SignalColor" NOT NULL,
    "desiredEwSignal" "SignalColor" NOT NULL,
    "actualNsSignal" "SignalColor",
    "actualEwSignal" "SignalColor",
    "status" "CommandAckStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "ControllerCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "direction" "Direction",
    "mode" "JunctionMode" NOT NULL,
    "desiredState" JSONB NOT NULL,
    "actualState" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Junction_code_key" ON "Junction"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Junction_pendingCommandId_key" ON "Junction"("pendingCommandId");

-- CreateIndex
CREATE INDEX "VehiclePresence_junctionId_direction_isPresent_idx" ON "VehiclePresence"("junctionId", "direction", "isPresent");

-- CreateIndex
CREATE UNIQUE INDEX "VehiclePresence_junctionId_vehicleId_key" ON "VehiclePresence"("junctionId", "vehicleId");

-- CreateIndex
CREATE UNIQUE INDEX "TelemetryEvent_eventId_key" ON "TelemetryEvent"("eventId");

-- CreateIndex
CREATE INDEX "TelemetryEvent_junctionId_createdAt_idx" ON "TelemetryEvent"("junctionId", "createdAt");

-- CreateIndex
CREATE INDEX "TelemetryEvent_junctionId_vehicleId_sequenceNo_idx" ON "TelemetryEvent"("junctionId", "vehicleId", "sequenceNo");

-- CreateIndex
CREATE INDEX "ControllerCommand_junctionId_status_idx" ON "ControllerCommand"("junctionId", "status");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_createdAt_idx" ON "AuditLog"("junctionId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_eventType_idx" ON "AuditLog"("junctionId", "eventType");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_direction_idx" ON "AuditLog"("junctionId", "direction");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_mode_idx" ON "AuditLog"("junctionId", "mode");

-- AddForeignKey
ALTER TABLE "VehiclePresence" ADD CONSTRAINT "VehiclePresence_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelemetryEvent" ADD CONSTRAINT "TelemetryEvent_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControllerCommand" ADD CONSTRAINT "ControllerCommand_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
