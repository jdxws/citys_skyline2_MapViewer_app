using System;
using System.Globalization;
using Game.City;
using Game.Simulation;
using Newtonsoft.Json.Linq;
using Unity.Entities;

namespace SkylensAtlas.Export
{
    internal static class CityStatisticsExport
    {
        internal const string FileName = "CityStatistics.json";

        internal static JObject Capture(World world)
        {
            var result = new JObject { ["schemaVersion"] = 1, ["source"] = "CitiesSkylinesII" };
            var cityConfig = world.GetExistingSystemManaged<CityConfigurationSystem>();
            var cityName = cityConfig?.cityName?.Trim();
            if (!string.IsNullOrEmpty(cityName))
                result["cityName"] = cityName;
            var time = world.GetExistingSystemManaged<TimeSystem>();
            if (time != null)
                result["gameTime"] = time.GetCurrentDateTime().ToString("s", CultureInfo.InvariantCulture);

            var households = world.GetExistingSystemManaged<CountHouseholdDataSystem>();
            if (households != null && !households.IsCountDataNotReady())
            {
                result["demographics"] = new JObject
                {
                    // The game uses this counter to populate City.Population.m_Population.
                    ["population"] = households.MovedInCitizenCount,
                    ["unemploymentRate"] = households.WorkableCitizenCount > 0
                        ? new JValue(households.UnemploymentRate) : JValue.CreateNull(),
                    ["workforce"] = households.WorkableCitizenCount,
                    ["employed"] = households.CityWorkerCount,
                    ["age"] = new JObject
                    {
                        ["child"] = households.ChildrenCount,
                        ["teen"] = households.TeenCount,
                        ["adult"] = households.AdultCount,
                        ["senior"] = households.SeniorCount,
                    },
                    ["education"] = new JObject
                    {
                        ["uneducated"] = households.UneducatedCount,
                        ["poorlyEducated"] = households.PoorlyEducatedCount,
                        ["educated"] = households.EducatedCount,
                        ["wellEducated"] = households.WellEducatedCount,
                        ["highlyEducated"] = households.HighlyEducatedCount,
                    },
                };
            }

            var budget = world.GetExistingSystemManaged<CityServiceBudgetSystem>();
            var history = TreasuryHistory(world.GetExistingSystemManaged<CityStatisticsSystem>());
            if (budget != null || history.Count > 0)
            {
                var finance = new JObject { ["treasuryHistory"] = history };
                if (budget != null)
                {
                    // The game's expense getter returns a negative amount.
                    long revenue = budget.GetTotalIncome(), expenses = -(long)budget.GetTotalExpenses();
                    finance["monthlyRevenue"] = revenue;
                    finance["monthlyExpenses"] = expenses;
                    finance["monthlyBalance"] = revenue - expenses;
                }
                result["finance"] = finance;
            }
            return result["demographics"] != null || result["finance"] != null ? result : null;
        }

        private static JArray TreasuryHistory(CityStatisticsSystem statistics)
        {
            var result = new JArray();
            if (statistics == null || statistics.sampleCount < 2) return result;

            statistics.CompleteWriters();
            using var money = statistics.GetStatisticDataArrayLong(StatisticType.Money, 0);
            int count = Math.Min(statistics.sampleCount, money.Length);
            if (count < 2) return result;
            int latestIndex = statistics.sampleCount - 1;
            uint latestFrame = statistics.GetSampleFrameIndex(latestIndex);
            // Preserve both ends of the available history while bounding snapshot size.
            int stride = Math.Max(1, (int)Math.Ceiling((count - 1) / 511d));
            for (int age = count - 1; ; age = Math.Max(0, age - stride))
            {
                uint frame = statistics.GetSampleFrameIndex(latestIndex - age);
                result.Add(new JObject
                {
                    ["daysAgo"] = unchecked(latestFrame - frame) / (double)TimeSystem.kTicksPerDay,
                    ["treasury"] = money[money.Length - 1 - age],
                });
                if (age == 0) return result;
            }
        }
    }
}
