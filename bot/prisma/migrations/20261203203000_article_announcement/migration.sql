CREATE TABLE "article_announcement" (
    "url" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "messageId" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    PRIMARY KEY ("channel","url")
);
