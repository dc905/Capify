-- CreateTable
CREATE TABLE "CapacityRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "productIds" TEXT NOT NULL DEFAULT '[]',
    "productTitles" TEXT NOT NULL DEFAULT '{}',
    "weights" TEXT NOT NULL DEFAULT '{}',
    "defaultCapacity" INTEGER NOT NULL,
    "weekdayCapacity" TEXT NOT NULL DEFAULT '{}',
    "dateOverrides" TEXT NOT NULL DEFAULT '{}',
    "leadDays" INTEGER NOT NULL DEFAULT 1,
    "cutoffTime" TEXT,
    "horizonDays" INTEGER NOT NULL DEFAULT 60,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ShopSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "validationId" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Allocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "customerName" TEXT,
    "pickupDate" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "lineItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantTitle" TEXT,
    "quantity" INTEGER NOT NULL,
    "units" INTEGER NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "CapacityRule_shop_idx" ON "CapacityRule"("shop");

-- CreateIndex
CREATE INDEX "Allocation_shop_pickupDate_idx" ON "Allocation"("shop", "pickupDate");

-- CreateIndex
CREATE UNIQUE INDEX "Allocation_shop_orderId_lineItemId_ruleId_key" ON "Allocation"("shop", "orderId", "lineItemId", "ruleId");
